import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import { prisma } from "../src/config/prisma";
import { monitorTick } from "../src/services/monitor";
import { api, login, resetDb, seed, startServers, stopServers } from "./helpers";

// A stand-in for Telegram and a Slack-style webhook that records every message.
const received: { channel: string; text: string }[] = [];
let hook: http.Server;

before(async () => {
  await startServers();
  hook = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const j = JSON.parse(body || "{}");
    received.push({ channel: req.url?.includes("/sendMessage") ? "telegram" : "webhook", text: j.text });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true}');
  });
  await new Promise<void>((ok) => hook.listen(4904, "127.0.0.1", () => ok()));
  process.env.ALERT_WEBHOOK_URL = "http://127.0.0.1:4904/hook";
  process.env.ALERT_TELEGRAM_BOT_TOKEN = "123:abc";
  process.env.ALERT_TELEGRAM_CHAT_ID = "999";
  process.env.ALERT_TELEGRAM_API = "http://127.0.0.1:4904";
});
after(async () => {
  hook.close();
  await stopServers();
});

let s: Awaited<ReturnType<typeof seed>>;
beforeEach(async () => {
  await resetDb();
  s = await seed();
  received.length = 0;
  await prisma.systemSetting.create({ data: { key: "lastBackupAt", value: new Date().toISOString() } });
});

const texts = () => received.filter((r) => r.channel === "webhook").map((r) => r.text);

describe("monitoring and alerts", () => {
  it("a stuck PENDING transaction alerts once on both channels, then reports resolved", async () => {
    const t = await prisma.transaction.create({
      data: { userId: s.retailer.id, type: "RECHARGE", operatorId: s.op.id, apiProviderId: s.v1.id, identifier: "9800000060", amount: 100, deduction: 100, status: "PENDING", createdAt: new Date(Date.now() - 45 * 60_000) },
    });
    await monitorTick();
    assert.equal(texts().length, 1);
    assert.match(texts()[0], /1 transaction\(s\) PENDING/);
    assert.equal(received.filter((r) => r.channel === "telegram").length, 1);
    await monitorTick(); // still a problem — not repeated within the hour
    assert.equal(texts().length, 1);
    await prisma.transaction.update({ where: { id: t.id }, data: { status: "SUCCESS" } });
    await monitorTick();
    assert.equal(texts().length, 2);
    assert.match(texts()[1], /RESOLVED/);
  });

  it("low and empty vendor balance (warning vs critical)", async () => {
    await prisma.apiProvider.update({ where: { id: s.v1.id }, data: { walletBalance: 1000 } });
    await monitorTick();
    assert.match(texts().at(-1)!, /WARNING: Low API balance: Vendor V1 ₹1000/);
    await prisma.apiProvider.update({ where: { id: s.v1.id }, data: { walletBalance: 0 } });
    await monitorTick();
    assert.match(texts().at(-1)!, /CRITICAL: Low API balance/); // level change is sent at once
  });

  it("an old backup is critical", async () => {
    await prisma.systemSetting.update({ where: { key: "lastBackupAt" }, data: { value: new Date(Date.now() - 30 * 3600_000).toISOString() } });
    await monitorTick();
    assert.ok(texts().some((t) => /CRITICAL: Last backup was 30 hours ago/.test(t)));
  });

  it("System Health page: admin only; shows checks; test alert is delivered", async () => {
    const ad = await login(s.admin.phone);
    const rt = await login(s.retailer.phone);
    assert.equal((await api("GET", "/admin/system-health", undefined, rt)).status, 403);
    const r = await api("GET", "/admin/system-health", undefined, ad);
    assert.equal(r.status, 200);
    assert.ok(r.body.checks.find((c: { key: string }) => c.key === "pending-transactions"));
    assert.deepEqual(r.body.channels, { telegram: true, webhook: true });
    const t = await api("POST", "/admin/system-health/test-alert", {}, ad);
    assert.equal(t.body.delivered, true);
    assert.match(texts().at(-1)!, /Test alert/);
  });
});
