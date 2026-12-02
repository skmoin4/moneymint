import type { Server } from "http";
import express from "express";
import bcrypt from "bcrypt";
import assert from "node:assert/strict";
import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";

export const API = "http://127.0.0.1:4901";
export const VENDOR = "http://127.0.0.1:4902";

// ---- fake vendor ------------------------------------------------------------------------
type Outcome = "SUCCESS" | "FAILURE" | "PENDING";
export const vendor = {
  /** Outcome per mobile number (default SUCCESS). */
  behaviour: new Map<string, Outcome>(),
  /** Current state per our transaction id, returned by the status check. */
  state: new Map<string, Outcome>(),
  calls: [] as { kind: string; txnid: string; number?: string; vendor: string }[],
};

/** Calls received by the fake bank-verify / payout endpoints. */
export const fakeBank = { calls: [] as { path: string; body: Record<string, string> }[], payoutState: new Map<string, string>() };

function fakeVendorApp() {
  const app = express();
  app.use(express.json());
  // Penny-drop: account ending 0000 → not found; 9999 → vendor error (500).
  app.post("/bank/verify", (req, res) => {
    fakeBank.calls.push({ path: "verify", body: req.body });
    const acc = String(req.body.account);
    if (acc.endsWith("9999")) return res.status(500).json({ message: "upstream down" });
    if (acc.endsWith("0000")) return res.json({ status: "FAILED", message: "Invalid account" });
    res.json({ status: "SUCCESS", data: { name_at_bank: String(req.body.name).toUpperCase(), ref: `PD${Date.now()}` } });
  });
  // Payout: account ending 2222 → FAILED; 3333 → PENDING (status endpoint answers later).
  app.post("/payout/transfer", (req, res) => {
    fakeBank.calls.push({ path: "transfer", body: req.body });
    const acc = String(req.body.account);
    const status = acc.endsWith("2222") ? "FAILED" : acc.endsWith("3333") ? "PENDING" : "SUCCESS";
    fakeBank.payoutState.set(String(req.body.ref), status);
    res.json({ status, utr: status === "SUCCESS" ? `UTR${Date.now()}` : null, id: `po_${String(req.body.ref).slice(0, 8)}`, message: status === "FAILED" ? "Beneficiary bank down" : null });
  });
  // AEPS switch: records every request; Aadhaar ending 0000 → FAILED.
  app.post("/aeps/:op", (req, res) => {
    fakeBank.calls.push({ path: `aeps-${req.params.op}`, body: req.body });
    if (String(req.body.aadhaar).endsWith("0000")) return res.json({ status: "FAILED", message: "Biometric mismatch" });
    res.json({ status: "SUCCESS", rrn: "512345678901", balance: "15234.50", statement: [{ date: "01/12", type: "DR", amount: "100.00" }] });
  });
  // WhatsApp provider: records the request; number ending 0000 → rejected.
  app.post("/whatsapp/send", (req, res) => {
    fakeBank.calls.push({ path: "whatsapp", body: { ...req.body, auth: String(req.headers.authorization ?? "") } });
    if (String(req.body.to).endsWith("0000")) return res.status(400).json({ error: { message: "Recipient not on WhatsApp" } });
    res.json({ messages: [{ id: `wamid.${Date.now()}` }] });
  });
  app.get("/payout/status", (req, res) => {
    fakeBank.calls.push({ path: "status", body: req.query as Record<string, string> });
    const status = fakeBank.payoutState.get(String(req.query.ref)) ?? "PENDING";
    res.json({ status, utr: status === "SUCCESS" ? `UTR${Date.now()}` : null });
  });
  app.get("/:v/recharge", (req, res) => {
    const q = req.query as Record<string, string>;
    vendor.calls.push({ kind: "recharge", txnid: q.txnid, number: q.number, vendor: req.params.v });
    const outcome = vendor.behaviour.get(q.number) ?? "SUCCESS";
    vendor.state.set(q.txnid, outcome);
    res.json({ status: outcome, txid: `V-${q.txnid.slice(0, 8)}`, opid: outcome === "SUCCESS" ? `OP-${q.txnid.slice(0, 6)}` : "" });
  });
  app.get("/:v/status", (req, res) => {
    const q = req.query as Record<string, string>;
    vendor.calls.push({ kind: "status", txnid: q.txnid, vendor: req.params.v });
    const s = vendor.state.get(q.txnid) ?? "PENDING";
    res.json({ status: s, txid: `V-${q.txnid.slice(0, 8)}`, opid: s === "SUCCESS" ? `OP-${q.txnid.slice(0, 6)}` : "" });
  });
  return app;
}

let servers: Server[] = [];

export async function startServers() {
  const app = createApp();
  await new Promise<void>((ok) => servers.push(app.listen(4901, "127.0.0.1", () => ok())));
  await new Promise<void>((ok) => servers.push(fakeVendorApp().listen(4902, "127.0.0.1", () => ok())));
}

export async function stopServers() {
  await Promise.all(servers.map((s) => new Promise((ok) => s.close(ok))));
  servers = [];
  await prisma.$disconnect();
}

// ---- database ---------------------------------------------------------------------------
export async function resetDb() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  vendor.behaviour.clear();
  vendor.state.clear();
  vendor.calls.length = 0;
  fakeBank.calls.length = 0;
  fakeBank.payoutState.clear();
}

/** Ledger total must equal the sum of wallet balances (CLAUDE.md money rule 1). */
export async function assertLedgerInvariant() {
  const [row] = await prisma.$queryRaw<{ ledger: string | null; wallets: string | null }[]>`
    SELECT (SELECT COALESCE(sum(CASE WHEN type='CREDIT' THEN amount ELSE -amount END), 0) FROM "LedgerEntry")::text AS ledger,
           (SELECT COALESCE(sum(balance), 0) FROM "Wallet")::text AS wallets`;
  assert.equal(Number(row.ledger), Number(row.wallets), `ledger ${row.ledger} != wallets ${row.wallets}`);
}

export async function balance(userId: string) {
  return Number((await prisma.wallet.findUniqueOrThrow({ where: { userId } })).balance);
}

const PASSWORD = "pass1234";
let pwHash: string | null = null;

async function makeUser(phone: string, name: string, role: "ADMIN" | "MASTER_DISTRIBUTOR" | "DISTRIBUTOR" | "RETAILER", parentId: string | null, opening: number, packId: string | null) {
  pwHash ??= await bcrypt.hash(PASSWORD, 4);
  const user = await prisma.user.create({ data: { phone, name, role, parentId, passwordHash: pwHash, referralCode: `R${phone}`, commissionPackId: packId } });
  const wallet = await prisma.wallet.create({ data: { userId: user.id, balance: opening } });
  if (opening) {
    await prisma.ledgerEntry.create({ data: { walletId: wallet.id, type: "CREDIT", amount: opening, balanceAfter: opening, referenceType: "ADJUSTMENT", description: "test opening balance" } });
  }
  return user;
}

function vendorConfig(code: string) {
  return {
    method: "GET",
    url: `${VENDOR}/${code}/recharge?txnid={txnid}&number={mobile}&amount={amount}&op={opcode}`,
    statusField: "status",
    successValues: "SUCCESS",
    failureValues: "FAILURE",
    pendingValues: "PENDING",
    opRefField: "opid",
    vendorRefField: "txid",
    statusCheckUrl: `${VENDOR}/${code}/status?txnid={txnid}`,
    timeoutSeconds: 5,
  };
}

/** Admin → MD → Distributor → Retailer, operator JIO with two HTTP vendors, commission packs. */
export async function seed() {
  const op = await prisma.operator.create({ data: { name: "Jio", code: "JIO", type: "PREPAID" } });
  const mkPack = async (name: string, pct: number) =>
    prisma.commissionPack.create({ data: { name, slabs: { create: [{ operatorId: op.id, commissionType: "PERCENT", value: pct }] } } });
  const [pR, pD, pM] = await Promise.all([mkPack("Retailer 2%", 2), mkPack("Distributor 2.5%", 2.5), mkPack("MD 3%", 3)]);
  const admin = await makeUser("9100000001", "Admin", "ADMIN", null, 0, null);
  const md = await makeUser("9100000002", "MD", "MASTER_DISTRIBUTOR", admin.id, 10000, pM.id);
  const dist = await makeUser("9100000003", "Distributor", "DISTRIBUTOR", md.id, 10000, pD.id);
  const retailer = await makeUser("9100000004", "Retailer", "RETAILER", dist.id, 1000, pR.id);
  const retailer2 = await makeUser("9100000005", "Retailer Two", "RETAILER", dist.id, 1000, pR.id);
  const mkVendor = (code: string) =>
    prisma.apiProvider.create({
      data: {
        name: `Vendor ${code}`,
        code,
        providerType: "RECHARGE",
        baseUrl: VENDOR,
        apiKey: "k",
        apiSecret: "s",
        integrationType: "HTTP",
        httpConfig: vendorConfig(code),
        callbackToken: `cb-${code}-token`,
        walletBalance: 100000,
        smsAlertOnSuccess: false,
        smsAlertOnFailure: false,
      },
    });
  const v1 = await mkVendor("V1");
  const v2 = await mkVendor("V2");
  await prisma.operatorApiMapping.createMany({
    data: [
      { operatorId: op.id, apiProviderId: v1.id, priority: 1, vendorCommissionType: "PERCENT", vendorCommissionValue: 3.5 },
      { operatorId: op.id, apiProviderId: v2.id, priority: 2, vendorCommissionType: "PERCENT", vendorCommissionValue: 3.2 },
    ],
  });
  return { op, admin, md, dist, retailer, retailer2, v1, v2 };
}

// ---- HTTP -------------------------------------------------------------------------------
export async function api(method: string, path: string, body?: unknown, token?: string) {
  const r = await fetch(API + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: r.status, body: json };
}

export async function login(phone: string, password = PASSWORD) {
  const r = await api("POST", "/auth/login", { phone, password });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.token as string;
}

export const callback = (vendorCode: string, params: Record<string, string>, token = `cb-${vendorCode}-token`) =>
  fetch(`${API}/callback/provider/${vendorCode}?token=${token}&${new URLSearchParams(params)}`).then((r) => r.status);

/** A PID block as an RD service returns it (fake encrypted parts). */
export const SAMPLE_PID =
  '<PidData><Resp errCode="0" errInfo="Success" fCount="1" fType="2" nmPoints="38" qScore="72"/>' +
  '<DeviceInfo dpId="FAKE.TEST" rdsId="FAKE.WIN.001" rdsVer="1.0.0" mi="FAKE100" mc="CERT" dc="dc-1"/>' +
  '<Skey ci="20250930">' + "A".repeat(344) + '</Skey><Hmac>' + "B".repeat(64) + '</Hmac><Data type="X">' + "C".repeat(800) + "</Data></PidData>";
