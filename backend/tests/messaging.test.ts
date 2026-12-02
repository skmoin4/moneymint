import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { SMTPServer } from "smtp-server";
import { prisma } from "../src/config/prisma";
import { VENDOR, api, fakeBank, login, resetDb, seed, startServers, stopServers } from "./helpers";
import { notifyUser } from "../src/services/notify";

let s: Awaited<ReturnType<typeof seed>>;
let ad: string;
const mails: { from: string; to: string[]; raw: string; user?: string }[] = [];
let smtp: SMTPServer;
const SMTP_PORT = 4925;

// Meta WhatsApp Cloud API style request.
const waCfg = (extra: Record<string, unknown> = {}) => ({
  headers: "Authorization: Bearer {apikey}",
  templates: "ANNOUNCEMENT=announcement:en\nTRANSACTION_SUCCESS=txn_success:en_US",
  send: {
    method: "POST",
    url: `${VENDOR}/whatsapp/send`,
    bodyTemplate: '{"messaging_product":"whatsapp","to":"{mobile}","type":"template","template":{"name":"{template}","language":{"code":"{language}"},"components":[{"type":"body","parameters":{params_meta}}]}}',
    errorField: "error.message",
    messageIdField: "messages.0.id",
  },
  ...extra,
});

before(async () => {
  await startServers();
  smtp = new SMTPServer({
    authOptional: false,
    disabledCommands: ["STARTTLS"],
    onAuth(auth, _session, cb) {
      if (auth.username === "mailer" && auth.password === "smtp-pass") return cb(null, { user: auth.username });
      cb(new Error("Invalid login"));
    },
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (d) => (raw += d));
      stream.on("end", () => {
        mails.push({ from: session.envelope.mailFrom ? session.envelope.mailFrom.address : "", to: session.envelope.rcptTo.map((r) => r.address), raw, user: session.user as string });
        cb();
      });
    },
  });
  await new Promise<void>((r) => smtp.listen(SMTP_PORT, "127.0.0.1", () => r()));
});
after(async () => {
  await new Promise<void>((r) => smtp.close(() => r()));
  await stopServers();
});
beforeEach(async () => {
  await resetDb();
  s = await seed();
  ad = await login(s.admin.phone);
  mails.length = 0;
});

const waitFor = async (fn: () => Promise<boolean> | boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out");
};

describe("WhatsApp", () => {
  it("sends an approved template with the variables and logs the message id", async () => {
    let r = await api("PUT", "/admin/integrations/whatsapp", { mode: "HTTP", name: "Cloud API", apiKey: "wa-token", config: waCfg() }, ad);
    assert.equal(r.status, 200);
    r = await api("POST", "/admin/integrations/whatsapp/test", { phone: "9876543210", purpose: "ANNOUNCEMENT", vars: { message: 'Down tonight "1-2 am"' } }, ad);
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    const call = fakeBank.calls.find((c) => c.path === "whatsapp")!;
    const body = call.body as unknown as { to: string; template: { name: string; language: { code: string }; components: { parameters: { type: string; text: string }[] }[] }; auth: string };
    assert.equal(body.to, "919876543210");
    assert.equal(body.template.name, "announcement");
    assert.equal(body.template.language.code, "en");
    assert.deepEqual(body.template.components[0].parameters, [{ type: "text", text: 'Down tonight "1-2 am"' }]);
    assert.equal(body.auth, "Bearer wa-token");
    assert.match(r.body.log.providerMessageId, /^wamid\./);
    assert.equal(r.body.log.status, "SENT");
    // The admin view never returns the token.
    const view = await api("GET", "/admin/integrations/whatsapp", undefined, ad);
    assert.equal(JSON.stringify(view.body).includes("wa-token"), false);
  });

  it("logs provider errors and purposes without a template", async () => {
    await api("PUT", "/admin/integrations/whatsapp", { mode: "HTTP", name: "Cloud API", apiKey: "t", config: waCfg() }, ad);
    let r = await api("POST", "/admin/integrations/whatsapp/test", { phone: "9876540000", purpose: "ANNOUNCEMENT" }, ad);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.log.status, "FAILED");
    assert.equal(r.body.log.error, "Recipient not on WhatsApp");
    r = await api("POST", "/admin/integrations/whatsapp/test", { phone: "9876543211", purpose: "LOGIN_OTP" }, ad);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.log.status, "SKIPPED");
    const logs = await api("GET", "/admin/integrations/whatsapp/logs", undefined, ad);
    assert.equal(logs.body.total, 2);
  });

  it("sends broadcasts and the purposes picked for automatic messages", async () => {
    await api("PUT", "/admin/integrations/whatsapp", { mode: "HTTP", name: "Cloud API", apiKey: "t", config: waCfg({ autoPurposes: "TRANSACTION_SUCCESS" }) }, ad);
    const r = await api("POST", "/broadcast/whatsapp", { scope: "SPECIFIC_USER", userId: s.retailer.id, message: "Hello" }, ad);
    assert.equal(r.body.sent, 1);
    const { sendSms } = await import("../src/services/sms");
    await sendSms("9876543212", "TRANSACTION_SUCCESS", { service: "Recharge", amount: "199", number: "9876543212", ref: "OP1" });
    await sendSms("9876543213", "LOGIN_OTP", { otp: "123456" }); // not picked → SMS only
    await waitFor(async () => (await prisma.whatsappLog.count()) >= 2);
    await new Promise((res) => setTimeout(res, 200));
    const rows = await prisma.whatsappLog.findMany({ orderBy: { createdAt: "asc" } });
    assert.deepEqual(rows.map((x) => [x.purpose, x.template, x.status]), [["ANNOUNCEMENT", "announcement", "SENT"], ["TRANSACTION_SUCCESS", "txn_success", "SENT"]]);
    const auto = fakeBank.calls.filter((c) => c.path === "whatsapp")[1].body as unknown as { template: { components: { parameters: { text: string }[] }[] } };
    // Variables in the SMS template's order: service, amount, number, ref.
    assert.deepEqual(auto.template.components[0].parameters.map((p) => p.text), ["Recharge", "199", "9876543212", "OP1"]);
  });

  it("off by default: nothing is sent", async () => {
    const r = await api("POST", "/admin/integrations/whatsapp/test", { phone: "9876543210" }, ad);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.log.status, "SKIPPED");
    assert.equal(fakeBank.calls.length, 0);
  });
});

describe("Email (SMTP)", () => {
  const smtpCfg = { host: "127.0.0.1", port: SMTP_PORT, secure: false, username: "mailer", fromAddress: "alerts@moneymint.test", fromName: "MoneyMint", copyNotifications: true };

  it("sends through SMTP with login, logs it, and keeps the password write-only", async () => {
    let r = await api("PUT", "/admin/integrations/email", { mode: "SMTP", name: "Test SMTP", apiSecret: "smtp-pass", config: smtpCfg }, ad);
    assert.equal(r.status, 200);
    r = await api("POST", "/admin/integrations/email/test", { to: "owner@example.com" }, ad);
    assert.equal(r.body.ok, true, JSON.stringify(r.body));
    assert.equal(mails.length, 1);
    assert.deepEqual(mails[0].to, ["owner@example.com"]);
    assert.equal(mails[0].from, "alerts@moneymint.test");
    assert.equal(mails[0].user, "mailer");
    assert.match(mails[0].raw, /Subject: MoneyMint test email/);
    const view = await api("GET", "/admin/integrations/email", undefined, ad);
    assert.equal(view.body.hasApiSecret, true);
    assert.equal(JSON.stringify(view.body).includes("smtp-pass"), false);
  });

  it("logs a failed login instead of throwing", async () => {
    await api("PUT", "/admin/integrations/email", { mode: "SMTP", name: "Test SMTP", apiSecret: "wrong", config: smtpCfg }, ad);
    const r = await api("POST", "/admin/integrations/email/test", { to: "owner@example.com" }, ad);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.log.status, "FAILED");
    assert.ok(r.body.log.error);
    assert.equal(mails.length, 0);
  });

  it("broadcast emails and notification copies reach users with an email", async () => {
    await api("PUT", "/admin/integrations/email", { mode: "SMTP", name: "Test SMTP", apiSecret: "smtp-pass", config: smtpCfg }, ad);
    await prisma.user.update({ where: { id: s.retailer.id }, data: { email: "retailer@example.com" } });
    const r = await api("POST", "/broadcast/email", { scope: "SPECIFIC_USER", userId: s.retailer.id, subject: "Offer", message: "Extra commission today" }, ad);
    assert.equal(r.body.sent, 1);
    await notifyUser(s.retailer.id, "Recharge of Rs.199 successful", { title: "Recharge successful" });
    await waitFor(() => mails.length === 2);
    assert.match(mails[1].raw, /Subject: Recharge successful/);
    const logs = await api("GET", "/admin/integrations/email/logs?search=RETAILER", undefined, ad);
    assert.equal(logs.body.total, 2);
  });

  it("rejects unknown modes and invalid test addresses", async () => {
    let r = await api("PUT", "/admin/integrations/email", { mode: "HTTP", config: {} }, ad);
    assert.equal(r.status, 400);
    r = await api("POST", "/admin/integrations/email/test", { to: "not-an-email" }, ad);
    assert.equal(r.status, 400);
  });
});
