import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma";
import { api, assertLedgerInvariant, balance, login, resetDb, seed, startServers, stopServers } from "./helpers";

// Findings of the pre-launch end-to-end review (scripts/e2e-walkthrough.mjs), kept as tests.
let s: Awaited<ReturnType<typeof seed>>;
before(startServers);
after(stopServers);
beforeEach(async () => {
  await resetDb();
  s = await seed();
});

describe("money amounts", () => {
  it("amounts finer than a paisa or absurdly large are refused, never rounded", async () => {
    const rt = await login(s.retailer.phone);
    const dist = await login(s.dist.phone);
    for (const amount of [0.001, 0.005, 10.555, 1e12, Number.MAX_SAFE_INTEGER, -1, 0]) {
      const r = await api("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9876500000", amount, clientRef: `odd-${Math.random()}` }, rt);
      assert.equal(r.status, 400, `recharge ${amount}: ${JSON.stringify(r.body)}`);
      const t = await api("POST", "/wallet/transfer", { toUserId: s.retailer.id, amount, paymentMode: "CASH" }, dist);
      assert.equal(t.status, 400, `transfer ${amount}`);
    }
    const ok = await api("POST", "/wallet/transfer", { toUserId: s.retailer.id, amount: 10.55, paymentMode: "CASH" }, dist);
    assert.equal(ok.status, 201);
    assert.equal(await balance(s.retailer.id), 1010.55);
    await assertLedgerInvariant();
  });
});

describe("manual settlement is admin-only", () => {
  it("a distributor/MD can't mark its network's transactions failed/refunded; the admin can", async () => {
    const rt = await login(s.retailer.phone);
    const r = await api("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9876500000", amount: 100, clientRef: "manual-1" }, rt);
    const id = r.body.transaction.id;
    for (const phone of [s.dist.phone, s.md.phone]) {
      const t = await login(phone);
      assert.equal((await api("POST", `/admin/transactions/${id}/action`, { outcome: "REFUND" }, t)).status, 403);
      assert.equal((await api("POST", "/admin/transactions/bulk-action", { ids: [id], outcome: "REFUND" }, t)).status, 403);
      assert.equal((await api("POST", `/recharge/${id}/resolve`, { outcome: "FAILED" }, t)).status, 403);
      assert.equal((await api("GET", "/admin/transactions", undefined, t)).status, 200, "managers can still view");
    }
    const before = await balance(s.retailer.id);
    const ad = await login(s.admin.phone);
    assert.equal((await api("POST", `/admin/transactions/${id}/action`, { outcome: "REFUND" }, ad)).status, 200);
    assert.ok((await balance(s.retailer.id)) > before);
    await assertLedgerInvariant();
  });
});

describe("refunds", () => {
  it("six refunds of the same SUCCESS transaction at once refund it exactly once", async () => {
    const rt = await login(s.retailer.phone);
    const r = await api("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9876500000", amount: 100, clientRef: "refund-race-1" }, rt);
    assert.equal(r.body.transaction.status, "SUCCESS");
    const id = r.body.transaction.id;
    const ad = await login(s.admin.phone);
    const before = await balance(s.retailer.id);
    const results = await Promise.all(Array.from({ length: 6 }, () => api("POST", `/admin/transactions/${id}/action`, { outcome: "REFUND" }, ad)));
    assert.deepEqual(results.map((x) => x.status).sort(), [200, 409, 409, 409, 409, 409]);
    assert.equal(await balance(s.retailer.id), before + 98); // 100 paid less the 2% commission it had kept
    assert.equal(await prisma.ledgerEntry.count({ where: { referenceId: id, referenceType: "REFUND" } }), 1);
    await assertLedgerInvariant();
  });
});

describe("vendor identity", () => {
  const VENDOR_KEYS = ["apiProvider", "apiProviderId", "apiResponse", "vendorRefId", "vendorCommission", "vendorMargin", "routingRuleId"];
  const leaked = (body: unknown) => VENDOR_KEYS.filter((k) => JSON.stringify(body).includes(`"${k}"`));

  it("retailer, distributor and MD never see which vendor handled a transaction; the admin does", async () => {
    const rt = await login(s.retailer.phone);
    const r = await api("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9876500000", amount: 100, clientRef: "vendor-hide-1" }, rt);
    assert.equal(r.status, 201);
    assert.deepEqual(leaked(r.body), [], "recharge reply");
    assert.ok(r.body.transaction.providerRefId, "operator ref stays (receipt)");
    const id = r.body.transaction.id;
    assert.deepEqual(leaked((await api("GET", `/recharge/status/${id}`, undefined, rt)).body), []);
    assert.deepEqual(leaked((await api("GET", "/recharge/history", undefined, rt)).body), []);
    const c = await api("POST", "/complaints", { subject: "Not received", description: "Customer did not get it", transactionRef: id }, rt);
    assert.deepEqual(leaked((await api("GET", `/complaints/${c.body.complaint.id}`, undefined, rt)).body), []);
    for (const phone of [s.dist.phone, s.md.phone]) {
      const t = await login(phone);
      assert.deepEqual(leaked((await api("GET", "/admin/transactions", undefined, t)).body), [], "manager transaction list");
      assert.deepEqual(leaked((await api("GET", "/recharge/history", undefined, t)).body), []);
      assert.equal((await api("GET", "/recharge/provider-stats", undefined, t)).status, 403);
      const csv = await fetch(`http://127.0.0.1:4901/admin/transactions/export`, { headers: { Authorization: `Bearer ${t}` } }).then((x) => x.text());
      assert.ok(!/vendorMargin|,api,|Vendor V1/.test(csv.split("\n")[0] + csv), "manager export has no vendor columns");
    }
    const ad = await login(s.admin.phone);
    const adminList = await api("GET", "/admin/transactions", undefined, ad);
    assert.ok(leaked(adminList.body).includes("apiProvider"), "admin still sees the vendor");
    assert.equal((await api("GET", "/recharge/provider-stats", undefined, ad)).status, 200);
  });
});

describe("message logs", () => {
  it("a manager sees only WhatsApp/email logs of its own network", async () => {
    await prisma.user.update({ where: { id: s.retailer.id }, data: { email: "rt@example.com" } });
    await prisma.whatsappLog.createMany({
      data: [
        { toPhone: s.retailer.phone, message: "mine", status: "SENT", provider: "MOCK" },
        { toPhone: "9999999999", message: "someone else's", status: "SENT", provider: "MOCK" },
      ],
    });
    await prisma.emailLog.createMany({
      data: [
        { toEmail: "rt@example.com", subject: "a", message: "mine", status: "SENT", provider: "MOCK" },
        { toEmail: "other@example.com", subject: "b", message: "someone else's", status: "SENT", provider: "MOCK" },
      ],
    });
    const dist = await login(s.dist.phone);
    const wa = await api("GET", "/broadcast/whatsapp-logs", undefined, dist);
    assert.deepEqual(wa.body.logs.map((l: { message: string }) => l.message), ["mine"]);
    const em = await api("GET", "/broadcast/email-logs", undefined, dist);
    assert.deepEqual(em.body.logs.map((l: { message: string }) => l.message), ["mine"]);
    const ad = await login(s.admin.phone);
    assert.equal((await api("GET", "/broadcast/whatsapp-logs", undefined, ad)).body.total, 2);
  });
});

describe("login", () => {
  it("10 wrong passwords lock that account for 15 minutes, whatever the IP", async () => {
    for (let i = 0; i < 10; i++) assert.equal((await api("POST", "/auth/login", { phone: s.retailer.phone, password: "wrong-pass" })).status, 401);
    const r = await api("POST", "/auth/login", { phone: s.retailer.phone, password: "pass1234" });
    assert.equal(r.status, 429);
    // Other accounts are unaffected.
    assert.equal((await api("POST", "/auth/login", { phone: s.retailer2.phone, password: "pass1234" })).status, 200);
  });

  it("the role is read from the database on every request, not trusted from the token", async () => {
    const t = await login(s.dist.phone);
    assert.equal((await api("GET", "/reports/account-summary", undefined, t)).status, 200);
    await prisma.user.update({ where: { id: s.dist.id }, data: { role: "RETAILER" } });
    assert.equal((await api("GET", "/reports/account-summary", undefined, t)).status, 403);
  });
});
