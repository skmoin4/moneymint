import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma";
import { api, assertLedgerInvariant, balance, callback, login, resetDb, seed, startServers, stopServers, vendor } from "./helpers";

// The money rules from CLAUDE.md, checked end to end through the HTTP API.

let s: Awaited<ReturnType<typeof seed>>;
let rt: string;
let ad: string;
let n = 0;
const ref = () => `test-${Date.now()}-${n++}`;
const recharge = (number: string, amount: number, token = rt, clientRef = ref()) =>
  api("POST", "/recharge", { operatorCode: "JIO", mobileNumber: number, amount, clientRef }, token);

before(startServers);
after(stopServers);
beforeEach(async () => {
  await resetDb();
  s = await seed();
  rt = await login(s.retailer.phone);
  ad = await login(s.admin.phone);
});

describe("recharge settlement", () => {
  it("SUCCESS debits the wallet, pays the commission chain and the vendor margin, keeps the ledger equal", async () => {
    const r = await recharge("9800000001", 100);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.transaction.status, "SUCCESS");
    // Retailer 2% → +2; distributor 2.5−2 = 0.5; MD 3−2.5 = 0.5.
    assert.equal(await balance(s.retailer.id), 1000 - 100 + 2);
    assert.equal(await balance(s.dist.id), 10000 + 0.5);
    assert.equal(await balance(s.md.id), 10000 + 0.5);
    const v1 = await prisma.apiProvider.findUniqueOrThrow({ where: { id: s.v1.id } });
    assert.equal(Number(v1.walletBalance), 100000 - (100 - 3.5)); // vendor keeps its 3.5% margin
    await assertLedgerInvariant();
  });

  it("FAILED refunds in full and pays nothing", async () => {
    vendor.behaviour.set("9800000002", "FAILURE");
    const r = await recharge("9800000002", 100);
    assert.equal(r.body.transaction.status, "FAILED");
    assert.equal(await balance(s.retailer.id), 1000);
    assert.equal(await balance(s.dist.id), 10000);
    await assertLedgerInvariant();
  });

  it("insufficient balance is refused and nothing is written (debit-then-check rolls back)", async () => {
    const r = await recharge("9800000003", 5000);
    assert.equal(r.status, 400);
    assert.equal(await balance(s.retailer.id), 1000);
    assert.equal(await prisma.transaction.count(), 0);
    await assertLedgerInvariant();
  });

  it("parallel recharges can never take the wallet below zero", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => recharge(`98000001${i}0`, 400)));
    const ok = results.filter((r) => r.status === 201).length;
    assert.equal(ok, 2, results.map((r) => r.status).join(","));
    assert.ok((await balance(s.retailer.id)) >= 0);
    await assertLedgerInvariant();
  });

  it("the same clientRef sent 6 times at once creates one transaction (5 rounds)", async () => {
    for (let round = 0; round < 5; round++) {
      const cref = ref();
      const results = await Promise.all(Array.from({ length: 6 }, () => recharge("9800000004", 50, rt, cref)));
      assert.ok(results.every((r) => r.status === 201 || r.status === 200), `round ${round}: ${results.map((r) => r.status).join(",")}`);
      assert.equal(results.filter((r) => r.status === 201).length, 1);
    }
    assert.equal(await prisma.transaction.count(), 5);
    assert.equal(await balance(s.retailer.id), 1000 - 5 * (50 - 1));
    await assertLedgerInvariant();
  });
});

describe("PENDING transactions", () => {
  async function pending(number: string, amount = 100) {
    vendor.behaviour.set(number, "PENDING");
    const r = await recharge(number, amount);
    assert.equal(r.body.transaction.status, "PENDING");
    return r.body.transaction.id as string;
  }

  it("callback, status check and admin action racing settle exactly once", async () => {
    const id = await pending("9800000010");
    vendor.state.set(id, "SUCCESS");
    await Promise.all([
      callback("V1", { txnid: id, status: "SUCCESS", opref: "OPX" }),
      callback("V1", { txnid: id, status: "SUCCESS", opref: "OPX" }),
      api("POST", `/admin/transactions/${id}/check-status`, {}, ad),
      api("POST", `/admin/transactions/${id}/action`, { outcome: "SUCCESS", providerRefId: "OPX" }, ad),
    ]);
    const t = await prisma.transaction.findUniqueOrThrow({ where: { id } });
    assert.equal(t.status, "SUCCESS");
    assert.equal(await prisma.commissionPayout.count({ where: { transactionId: id } }), 3); // retailer, distributor, MD — once each
    assert.equal(await balance(s.retailer.id), 1000 - 100 + 2);
    await assertLedgerInvariant();
  });

  it("a FAILED callback refunds once, even when repeated", async () => {
    const id = await pending("9800000011");
    for (let i = 0; i < 3; i++) await callback("V1", { txnid: id, status: "FAILURE" });
    assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id } })).status, "FAILED");
    assert.equal(await balance(s.retailer.id), 1000);
    assert.equal(await prisma.ledgerEntry.count({ where: { referenceId: id, referenceType: "REFUND" } }), 1);
    await assertLedgerInvariant();
  });

  it("a callback with a wrong token is refused and changes nothing", async () => {
    const id = await pending("9800000012");
    assert.equal(await callback("V1", { txnid: id, status: "SUCCESS" }, "forged"), 403);
    assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id } })).status, "PENDING");
  });

  it("a PENDING transaction is never sent to a second vendor", async () => {
    await pending("9800000013");
    assert.deepEqual(vendor.calls.filter((c) => c.kind === "recharge").map((c) => c.vendor), ["V1"]);
  });
});

describe("failover and refunds", () => {
  it("fails over to API 2 only when API 1 is unreachable", async () => {
    await prisma.apiProvider.update({ where: { id: s.v1.id }, data: { httpConfig: { ...(s.v1.httpConfig as object), url: "http://127.0.0.1:4999/recharge?txnid={txnid}" } } });
    const r = await recharge("9800000020", 100);
    assert.equal(r.body.transaction.status, "SUCCESS");
    // Which vendor handled it isn't in the retailer's reply (hidden from non-admins): read the DB.
    assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id: r.body.transaction.id } })).apiProviderId, s.v2.id);
    await assertLedgerInvariant();
  });

  it("refunding a SUCCESS transaction reverses the whole commission chain", async () => {
    const r = await recharge("9800000021", 200);
    const id = r.body.transaction.id;
    const refund = await api("POST", `/admin/transactions/${id}/action`, { outcome: "REFUND", remark: "test" }, ad);
    assert.equal(refund.status, 200, JSON.stringify(refund.body));
    assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id } })).status, "REFUNDED");
    assert.equal(await balance(s.retailer.id), 1000);
    assert.equal(await balance(s.dist.id), 10000);
    assert.equal(await balance(s.md.id), 10000);
    assert.equal(Number((await prisma.apiProvider.findUniqueOrThrow({ where: { id: s.v1.id } })).walletBalance), 100000);
    await assertLedgerInvariant();
  });
});
