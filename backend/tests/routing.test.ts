import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma";
import { istMinutes } from "../src/services/routing";
import { api, assertLedgerInvariant, balance, login, resetDb, seed, startServers, stopServers, vendor } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
let rt: string;
let ad: string;
let n = 0;
const recharge = (number: string, amount: number) => api("POST", "/recharge", { operatorCode: "JIO", mobileNumber: number, amount, clientRef: `rt-${Date.now()}-${n++}` }, rt);
const sentTo = () => vendor.calls.filter((c) => c.kind === "recharge").map((c) => c.vendor);

before(startServers);
after(stopServers);
beforeEach(async () => {
  await resetDb();
  s = await seed();
  rt = await login(s.retailer.phone);
  ad = await login(s.admin.phone);
});

describe("custom API routing", () => {
  it("without rules the operator's API 1 is used", async () => {
    await recharge("9800000050", 100);
    assert.deepEqual(sentTo(), ["V1"]);
  });

  it("an amount rule sends to its API and records the rule", async () => {
    const rule = await api("POST", "/routing-rules", { name: "100-500 via V2", priority: 1, operatorId: s.op.id, minAmount: 100, maxAmount: 500, providerIds: [s.v2.id] }, ad);
    assert.equal(rule.status, 201, JSON.stringify(rule.body));
    const r = await recharge("9800000051", 150);
    assert.deepEqual(sentTo(), ["V2"]);
    assert.equal((await prisma.transaction.findUniqueOrThrow({ where: { id: r.body.transaction.id } })).routingRuleId, rule.body.rule.id);
    await recharge("9800000052", 50);
    assert.deepEqual(sentTo(), ["V2", "V1"]);
  });

  it("'only these APIs' fails and refunds instead of using another API", async () => {
    await api("POST", "/routing-rules", { name: "only V2", priority: 1, operatorId: s.op.id, providerIds: [s.v2.id], exclusive: true }, ad);
    await prisma.apiProvider.update({ where: { id: s.v2.id }, data: { isActive: false } });
    const r = await recharge("9800000053", 100);
    assert.equal(r.body.transaction.status, "FAILED");
    assert.deepEqual(sentTo(), []);
    assert.equal(await balance(s.retailer.id), 1000);
    await assertLedgerInvariant();
  });

  it("a rule with an API not set up for the operator is refused", async () => {
    const other = await prisma.apiProvider.create({ data: { name: "Unmapped", code: "UNM", providerType: "RECHARGE", baseUrl: "x", apiKey: "k", apiSecret: "s" } });
    const r = await api("POST", "/routing-rules", { name: "bad", priority: 1, operatorId: s.op.id, providerIds: [other.id] }, ad);
    assert.equal(r.status, 400);
  });

  it("time windows use India time and can cross midnight", async () => {
    const now = istMinutes();
    const hh = (m: number) => `${String(Math.floor(((m + 1440) % 1440) / 60)).padStart(2, "0")}:${String(((m + 1440) % 1440) % 60).padStart(2, "0")}`;
    await api("POST", "/routing-rules", { name: "now", priority: 1, operatorId: s.op.id, timeFrom: hh(now - 30), timeTo: hh(now + 30), providerIds: [s.v2.id] }, ad);
    await api("POST", "/routing-rules", { name: "later", priority: 0 + 2, operatorId: s.op.id, timeFrom: hh(now + 60), timeTo: hh(now + 120), providerIds: [s.v1.id], exclusive: true }, ad);
    await recharge("9800000054", 100);
    assert.deepEqual(sentTo(), ["V2"]);
  });
});
