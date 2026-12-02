import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma";
import { API, VENDOR, api, assertLedgerInvariant, balance, fakeBank, login, resetDb, seed, startServers, stopServers } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
let rt: string;
let ad: string;
let n = 0;

const bankCfg = {
  feeAmount: 0,
  verify: { method: "POST", url: `${VENDOR}/bank/verify`, bodyTemplate: '{"account":"{account}","ifsc":"{ifsc}","name":"{name}"}', successField: "status", successValues: "SUCCESS", errorField: "message", nameField: "data.name_at_bank" },
};
const payoutCfg = (extra: Record<string, unknown> = {}, url = `${VENDOR}/payout/transfer`) => ({
  feeType: "FLAT",
  feeValue: 5,
  minAmount: 10,
  maxAmount: 50000,
  dailyLimit: 2000,
  approval: "NONE",
  transfer: { method: "POST", url, bodyTemplate: '{"ref":"{ref}","account":"{account}","ifsc":"{ifsc}","amount":"{amount}","mode":"{mode}"}', statusField: "status", successValues: "SUCCESS", failureValues: "FAILED", utrField: "utr", vendorRefField: "id", errorField: "message" },
  status: { method: "GET", url: `${VENDOR}/payout/status?ref={ref}`, statusField: "status", successValues: "SUCCESS", failureValues: "FAILED", utrField: "utr" },
  ...extra,
});
const setPayout = (extra: Record<string, unknown> = {}, url?: string) => api("PUT", "/admin/integrations/payout", { mode: "HTTP", name: "Fake payouts", config: payoutCfg(extra, url) }, ad);
const addAccount = (accountNumber: string, holderName = "Retailer") => api("POST", "/payouts/accounts", { accountNumber, ifsc: "HDFC0000123", holderName }, rt);
const withdraw = (accountId: string, amount: number, clientRef = `po-${Date.now()}-${n++}`) => api("POST", "/payouts", { accountId, amount, mode: "IMPS", clientRef }, rt);

before(startServers);
after(stopServers);
beforeEach(async () => {
  await resetDb();
  s = await seed();
  await prisma.user.update({ where: { id: s.retailer.id }, data: { kycStatus: "APPROVED" } });
  await prisma.kycRequest.create({ data: { userId: s.retailer.id, panNumber: "ABCDE1234F", fullName: "Retailer", status: "APPROVED" } });
  rt = await login(s.retailer.phone);
  ad = await login(s.admin.phone);
  await api("PUT", "/admin/integrations/bank_verify", { mode: "HTTP", name: "Fake bank", config: bankCfg }, ad);
});

describe("payouts (wallet → own bank account)", () => {
  it("off by default; KYC and a verified own account are required", async () => {
    const acc = (await addAccount("111122223330")).body.account;
    assert.equal((await withdraw(acc.id, 100)).status, 400); // payouts off
    await setPayout();
    await prisma.user.update({ where: { id: s.retailer.id }, data: { kycStatus: "PENDING" } });
    const r = await withdraw(acc.id, 100);
    assert.equal(r.status, 403);
    assert.equal(r.body.code, "KYC_REQUIRED");
    assert.equal((await addAccount("111122220000")).status, 400); // bank says invalid
  });

  it("success: amount + fee debited once, UTR stored, ledger equal", async () => {
    await setPayout();
    const acc = (await addAccount("111122223330")).body.account;
    assert.equal(acc.verified, true);
    assert.equal(acc.nameMatchesKyc, true);
    const r = await withdraw(acc.id, 100);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.payout.status, "SUCCESS");
    assert.ok(r.body.payout.utr);
    assert.equal(await balance(s.retailer.id), 1000 - 105);
    assert.equal(fakeBank.calls.filter((c) => c.path === "transfer").length, 1);
    await assertLedgerInvariant();
  });

  it("bank failure refunds amount and fee", async () => {
    await setPayout();
    const acc = (await addAccount("111122222222")).body.account;
    const r = await withdraw(acc.id, 200);
    assert.equal(r.body.payout.status, "FAILED");
    assert.equal(r.body.payout.failureReason, "Beneficiary bank down");
    assert.equal(await balance(s.retailer.id), 1000);
    await assertLedgerInvariant();
  });

  it("pending → vendor webhook settles once; forged token refused", async () => {
    await setPayout();
    const cfg = (await api("GET", "/admin/integrations/payout", undefined, ad)).body;
    assert.match(cfg.webhookUrl, /\/callback\/payout\/[0-9a-f]{40}$/);
    const token = cfg.webhookUrl.split("/").pop();
    const acc = (await addAccount("111122223333")).body.account;
    const p = (await withdraw(acc.id, 300)).body.payout;
    assert.equal(p.status, "PROCESSING");
    assert.equal((await fetch(`${API}/callback/payout/${"0".repeat(40)}?ref=${p.id}&status=SUCCESS`)).status, 403);
    const hooks = await Promise.all([1, 2, 3].map(() => fetch(`${API}/callback/payout/${token}?ref=${p.id}&status=SUCCESS&utr=UTR777`).then((r) => r.status)));
    assert.deepEqual(hooks, [200, 200, 200]);
    const after = await prisma.payout.findUniqueOrThrow({ where: { id: p.id } });
    assert.equal(after.status, "SUCCESS");
    assert.equal(after.utr, "UTR777");
    await fetch(`${API}/callback/payout/${token}?ref=${p.id}&status=FAILED`); // late contradicting webhook: ignored
    assert.equal((await prisma.payout.findUniqueOrThrow({ where: { id: p.id } })).status, "SUCCESS");
    assert.equal(await balance(s.retailer.id), 1000 - 305);
    await assertLedgerInvariant();
  });

  it("same clientRef 5× at once → one payout; parallel payouts never overdraw; daily limit", async () => {
    await setPayout({ dailyLimit: 100000, maxAmount: 100000 });
    const acc = (await addAccount("111122223330")).body.account;
    const ref = `dup-${Date.now()}`;
    const same = await Promise.all(Array.from({ length: 5 }, () => withdraw(acc.id, 50, ref)));
    assert.ok(same.every((r) => r.status === 201 || r.status === 200), same.map((r) => r.status).join());
    assert.equal(await prisma.payout.count(), 1);
    const many = await Promise.all(Array.from({ length: 5 }, () => withdraw(acc.id, 400)));
    assert.equal(many.filter((r) => r.status === 201).length, 2, many.map((r) => r.status).join());
    assert.ok((await balance(s.retailer.id)) >= 0);
    await setPayout({ dailyLimit: 860 }); // 850 already today + 20 > 860
    assert.match((await withdraw(acc.id, 20)).body.error, /Daily withdrawal limit/);
    await assertLedgerInvariant();
  });

  it("approval: managers see but can't act; reject refunds; approve vs reject race → one wins", async () => {
    await setPayout({ approval: "ALL" });
    const acc = (await addAccount("111122223330")).body.account;
    const p1 = (await withdraw(acc.id, 100)).body.payout;
    assert.equal(p1.status, "REQUESTED");
    assert.equal(await balance(s.retailer.id), 895); // held
    const dist = await login(s.dist.phone);
    const list = await api("GET", "/admin/payouts?status=REQUESTED", undefined, dist);
    assert.equal(list.body.payouts.length, 1);
    assert.equal((await api("POST", `/admin/payouts/${p1.id}/approve`, {}, dist)).status, 403);
    assert.equal((await api("POST", `/admin/payouts/${p1.id}/reject`, { reason: "Wrong account" }, ad)).status, 200);
    assert.equal(await balance(s.retailer.id), 1000);
    const p2 = (await withdraw(acc.id, 100)).body.payout;
    const [a, b] = await Promise.all([api("POST", `/admin/payouts/${p2.id}/approve`, {}, ad), api("POST", `/admin/payouts/${p2.id}/reject`, { reason: "race" }, ad)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const final = await prisma.payout.findUniqueOrThrow({ where: { id: p2.id } });
    assert.ok(final.status === "SUCCESS" ? (await balance(s.retailer.id)) === 895 : (await balance(s.retailer.id)) === 1000);
    await assertLedgerInvariant();
  });

  it("an account in someone else's name always needs approval", async () => {
    await setPayout({ approval: "NONE" });
    const acc = (await addAccount("111122223330", "Someone Else")).body.account;
    assert.equal(acc.nameMatchesKyc, false);
    const p = (await withdraw(acc.id, 100)).body.payout;
    assert.equal(p.status, "REQUESTED");
    assert.equal(p.needsApproval, true);
  });

  it("vendor unreachable on approve → back in the queue, money held; works after fixing", async () => {
    await setPayout({ approval: "ALL" }, "http://127.0.0.1:4999/payout/transfer");
    const acc = (await addAccount("111122223330")).body.account;
    const p = (await withdraw(acc.id, 100)).body.payout;
    const r = await api("POST", `/admin/payouts/${p.id}/approve`, {}, ad);
    assert.equal(r.body.payout.status, "REQUESTED");
    assert.match(r.body.payout.failureReason, /not reachable/);
    assert.equal(await balance(s.retailer.id), 895);
    await setPayout({ approval: "ALL" });
    assert.equal((await api("POST", `/admin/payouts/${p.id}/approve`, {}, ad)).body.payout.status, "SUCCESS");
    await assertLedgerInvariant();
  });

  it("admin can settle a stuck PROCESSING payout by hand (UTR needed for success) and check status", async () => {
    await setPayout();
    const acc = (await addAccount("111122223333")).body.account;
    const p1 = (await withdraw(acc.id, 100)).body.payout;
    assert.equal((await api("POST", `/admin/payouts/${p1.id}/mark`, { outcome: "SUCCESS" }, ad)).status, 400);
    assert.equal((await api("POST", `/admin/payouts/${p1.id}/mark`, { outcome: "FAILED", reason: "Bank returned it" }, ad)).body.payout.status, "FAILED");
    const p2 = (await withdraw(acc.id, 100)).body.payout;
    fakeBank.payoutState.set(p2.id, "SUCCESS");
    assert.equal((await api("POST", `/admin/payouts/${p2.id}/check-status`, {}, ad)).body.payout.status, "SUCCESS");
    assert.equal(await balance(s.retailer.id), 1000 - 105);
    await assertLedgerInvariant();
  });
});
