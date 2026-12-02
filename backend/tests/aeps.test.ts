import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma";
import { SAMPLE_PID, VENDOR, api, assertLedgerInvariant, balance, fakeBank, login, resetDb, seed, startServers, stopServers } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
let rt: string;
let ad: string;
let n = 0;
const AADHAAR = "234567890124"; // valid checksum
const AADHAAR_FAIL = "456789030000"; // valid checksum, ends 0000

const body = (extra: Record<string, unknown> = {}) => ({ aadhaarNumber: AADHAAR, bankIin: "607152", bankName: "State Bank of India", customerMobile: "9812345678", pidData: SAMPLE_PID, clientRef: `aeps-${Date.now()}-${n++}`, ...extra });
const call = (op: string) => ({ method: "POST", url: `${VENDOR}/aeps/${op}`, bodyTemplate: '{"outlet":"{outletid}","aadhaar":"{aadhaar}","iin":"{iin}","amount":"{amount}","pid":"{pid_encoded}","ref":"{ref}"}', statusField: "status", successValues: "SUCCESS", failureValues: "FAILED", rrnField: "rrn", balanceField: "balance", statementField: "statement", errorField: "message" });

before(startServers);
after(stopServers);
beforeEach(async () => {
  await resetDb();
  s = await seed();
  const op = await prisma.operator.create({ data: { name: "Aadhaar Banking", code: "AEPS", type: "AEPS" } });
  await prisma.operatorApiMapping.create({ data: { operatorId: op.id, apiProviderId: s.v1.id, priority: 1 } });
  const pack = await prisma.commissionPack.findFirstOrThrow({ where: { name: "Retailer 2%" } });
  await prisma.commissionSlab.create({ data: { packId: pack.id, operatorId: op.id, commissionType: "FLAT", value: 10 } });
  rt = await login(s.retailer.phone);
  ad = await login(s.admin.phone);
  await api("PUT", "/admin/integrations/aeps", { mode: "MOCK", name: "Test AEPS", config: {} }, ad);
});

describe("AEPS with biometric (RD service) data", () => {
  it("rejects missing/failed captures and bad Aadhaar numbers", async () => {
    const failed = SAMPLE_PID.replace('errCode="0" errInfo="Success"', 'errCode="700" errInfo="Capture timed out"');
    let r = await api("POST", "/aeps/balance-enquiry", body({ pidData: failed }), rt);
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "BIOMETRIC_CAPTURE_FAILED");
    r = await api("POST", "/aeps/balance-enquiry", body({ pidData: "<xml>" + "x".repeat(60) + "</xml>" }), rt);
    assert.equal(r.status, 400);
    r = await api("POST", "/aeps/balance-enquiry", body({ aadhaarNumber: "234567890123" }), rt);
    assert.equal(r.status, 400);
  });

  it("cash withdrawal credits the retailer's wallet + commission; vendor owes the cash; nothing sensitive stored", async () => {
    const r = await api("POST", "/aeps/withdrawal", body({ amount: 1000 }), rt);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.transaction.status, "SUCCESS");
    assert.equal(r.body.transaction.identifier, "XXXXXXXX0124");
    assert.ok(r.body.receipt.rrn);
    assert.equal(await balance(s.retailer.id), 1000 + 1000 + 10);
    assert.equal(Number((await prisma.apiProvider.findUniqueOrThrow({ where: { id: s.v1.id } })).walletBalance), 100000 + 1000);
    const dump = JSON.stringify(await prisma.transaction.findMany()) + JSON.stringify(await prisma.ledgerEntry.findMany());
    assert.ok(!dump.includes(AADHAAR) && !dump.includes("CCCCCCCC"), "no Aadhaar / PID in the database");
    assert.equal(await prisma.providerCallLog.count(), 0);
    await assertLedgerInvariant();
  });

  it("balance enquiry and mini statement return the bank's answer; no money moves", async () => {
    const b = await api("POST", "/aeps/balance-enquiry", body(), rt);
    assert.equal(b.body.transaction.status, "SUCCESS");
    assert.ok(Number(b.body.receipt.balance) > 0);
    const m = await api("POST", "/aeps/mini-statement", body(), rt);
    assert.ok(Array.isArray(m.body.receipt.statement) && m.body.receipt.statement.length > 0);
    assert.equal(await balance(s.retailer.id), 1000);
  });

  it("a failed withdrawal moves nothing", async () => {
    const r = await api("POST", "/aeps/withdrawal", body({ aadhaarNumber: AADHAAR_FAIL, amount: 500 }), rt);
    assert.equal(r.body.transaction.status, "FAILED");
    assert.match(r.body.receipt.message, /Biometric mismatch/);
    assert.equal(await balance(s.retailer.id), 1000);
  });

  it("pending → status check and admin action race settle once; refund reverses the credit", async () => {
    const r = await api("POST", "/aeps/withdrawal", body({ amount: 107 }), rt);
    const id = r.body.transaction.id;
    assert.equal(r.body.transaction.status, "PENDING");
    await Promise.all([
      api("POST", `/admin/transactions/${id}/check-status`, {}, ad),
      api("POST", `/admin/transactions/${id}/action`, { outcome: "SUCCESS", providerRefId: "RRN1" }, ad),
      api("POST", `/admin/transactions/${id}/check-status`, {}, ad),
    ]);
    assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id } })).status, "SUCCESS");
    assert.equal(await balance(s.retailer.id), 1000 + 107 + 10);
    const refund = await api("POST", `/admin/transactions/${id}/action`, { outcome: "REFUND", remark: "bank reversed" }, ad);
    assert.equal(refund.status, 200, JSON.stringify(refund.body));
    assert.equal(await balance(s.retailer.id), 1000);
    assert.equal(Number((await prisma.apiProvider.findUniqueOrThrow({ where: { id: s.v1.id } })).walletBalance), 100000);
    await assertLedgerInvariant();
  });

  it("HTTP vendor: needs the outlet id; receives Aadhaar + PID; same clientRef → one transaction", async () => {
    await api("PUT", "/admin/integrations/aeps", { mode: "HTTP", name: "Fake switch", config: { withdraw: call("withdraw"), balance: call("balance"), statement: call("statement") } }, ad);
    const no = await api("POST", "/aeps/withdrawal", body({ amount: 500 }), rt);
    assert.equal(no.status, 400);
    assert.match(no.body.error, /outlet/);
    assert.equal((await api("PUT", `/aeps/outlets/${s.retailer.id}`, { outletId: "OUT-123" }, ad)).status, 200);
    const b = body({ amount: 500 });
    const results = await Promise.all([1, 2, 3].map(() => api("POST", "/aeps/withdrawal", b, rt)));
    assert.equal(results.filter((x) => x.status === 201).length, 1, results.map((x) => x.status).join());
    assert.equal(await prisma.transaction.count({ where: { type: "AEPS" } }), 1);
    const sent = fakeBank.calls.find((c) => c.path === "aeps-withdraw")!.body;
    assert.equal(sent.outlet, "OUT-123");
    assert.equal(sent.aadhaar, AADHAAR);
    assert.equal(Buffer.from(sent.pid, "base64").toString(), SAMPLE_PID);
    assert.equal(await balance(s.retailer.id), 1000 + 500 + 10);
    await assertLedgerInvariant();
  });
});
