import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma";
import { api, assertLedgerInvariant, balance, fakeBank, login, resetDb, seed, startServers, stopServers, VENDOR } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
let rt: string;
let ad: string;
let remitterId: string;

const httpConfig = (fee = 2, requireForDmt = false) => ({
  feeAmount: fee,
  requireForDmt,
  verify: {
    method: "POST",
    url: `${VENDOR}/bank/verify`,
    bodyTemplate: '{"account":"{account}","ifsc":"{ifsc}","name":"{name}"}',
    successField: "status",
    successValues: "SUCCESS",
    errorField: "message",
    nameField: "data.name_at_bank",
    refField: "data.ref",
  },
});

before(startServers);
after(stopServers);
beforeEach(async () => {
  await resetDb();
  s = await seed();
  const dmt = await prisma.operator.create({ data: { name: "Money Transfer", code: "DMT", type: "DMT" } });
  await prisma.operatorApiMapping.create({ data: { operatorId: dmt.id, apiProviderId: s.v1.id, priority: 1 } });
  rt = await login(s.retailer.phone);
  ad = await login(s.admin.phone);
  remitterId = (await api("POST", "/dmt/remitters", { name: "Ramesh", mobileNumber: "9811111111" }, rt)).body.remitter.id;
});

const addBen = (accountNumber: string, extra: Record<string, unknown> = {}) =>
  api("POST", `/dmt/remitters/${remitterId}/beneficiaries`, { name: "Suresh Kumar", accountNumber, ifsc: "SBIN0001234", bankName: "SBI", ...extra }, rt);

describe("bank account verification (penny-drop)", () => {
  it("validates IFSC and account number format", async () => {
    assert.equal((await addBen("12345678901", { ifsc: "SBIN1234" })).status, 400);
    assert.equal((await addBen("12AB45")).status, 400);
  });

  it("verifies through the vendor, charges the fee and stores the bank's name", async () => {
    await api("PUT", "/admin/integrations/bank_verify", { mode: "HTTP", name: "Fake bank", config: httpConfig(2) }, ad);
    const r = await addBen("123456789012", { verify: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.valid, true);
    assert.equal(r.body.nameAtBank, "SURESH KUMAR");
    assert.equal(r.body.beneficiary.verified, true);
    assert.equal(r.body.nameScore, 100);
    assert.equal(await balance(s.retailer.id), 998);
    assert.deepEqual(fakeBank.calls[0].body, { account: "123456789012", ifsc: "SBIN0001234", name: "Suresh Kumar" });
    await assertLedgerInvariant();
  });

  it("an account that doesn't exist is marked invalid and can't receive money", async () => {
    await api("PUT", "/admin/integrations/bank_verify", { mode: "HTTP", name: "Fake bank", config: httpConfig(2) }, ad);
    const r = await addBen("123456780000", { verify: true });
    assert.equal(r.body.valid, false);
    assert.equal(r.body.error, "Invalid account");
    const t = await api("POST", "/dmt/transfer", { remitterId, beneficiaryId: r.body.beneficiary.id, amount: 100, mode: "IMPS" }, rt);
    assert.equal(t.status, 400);
    assert.equal(t.body.code, "BENEFICIARY_INVALID");
  });

  it("vendor error → no fee kept (refunded), 502", async () => {
    await api("PUT", "/admin/integrations/bank_verify", { mode: "HTTP", name: "Fake bank", config: httpConfig(2) }, ad);
    const b = (await addBen("123456789999")).body.beneficiary;
    const r = await api("POST", `/dmt/remitters/${remitterId}/beneficiaries/${b.id}/verify`, {}, rt);
    assert.equal(r.status, 502);
    assert.equal(await balance(s.retailer.id), 1000);
    assert.equal((await prisma.beneficiary.findUniqueOrThrow({ where: { id: b.id } })).verified, null);
    await assertLedgerInvariant();
  });

  it("'required before transfer' blocks unverified beneficiaries, allows verified ones", async () => {
    await api("PUT", "/admin/integrations/bank_verify", { mode: "HTTP", name: "Fake bank", config: httpConfig(0, true) }, ad);
    const b = (await addBen("223456789012")).body.beneficiary;
    const blocked = await api("POST", "/dmt/transfer", { remitterId, beneficiaryId: b.id, amount: 100, mode: "IMPS" }, rt);
    assert.equal(blocked.body.code, "BENEFICIARY_NOT_VERIFIED");
    await api("POST", `/dmt/remitters/${remitterId}/beneficiaries/${b.id}/verify`, {}, rt);
    const ok = await api("POST", "/dmt/transfer", { remitterId, beneficiaryId: b.id, amount: 100, mode: "IMPS" }, rt);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const info = await api("GET", "/dmt/bank-verification", undefined, rt);
    assert.deepEqual(info.body, { available: true, fee: 0, requiredForTransfer: true });
  });

  it("admin settings: secrets hidden, retailer blocked, test check works", async () => {
    await api("PUT", "/admin/integrations/bank_verify", { mode: "HTTP", name: "Fake bank", apiKey: "secret-key-1", config: httpConfig() }, ad);
    const v = await api("GET", "/admin/integrations/bank_verify", undefined, ad);
    assert.equal(v.body.hasApiKey, true);
    assert.ok(!JSON.stringify(v.body).includes("secret-key-1"));
    assert.equal((await api("GET", "/admin/integrations/bank_verify", undefined, rt)).status, 403);
    const t = await api("POST", "/admin/integrations/bank_verify/test", { accountNumber: "123456781111", ifsc: "HDFC0000123", name: "Asha" }, ad);
    assert.equal(t.body.valid, true);
    assert.equal((await api("PUT", "/admin/integrations/bank_verify", { mode: "NOPE", config: {} }, ad)).status, 400);
  });
});
