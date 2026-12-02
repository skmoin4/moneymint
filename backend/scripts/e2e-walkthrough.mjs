/**
 * End-to-end walkthrough of the whole platform against a running backend on a FRESH database —
 * the way the owner and users would use it, through the public API only:
 *
 *   Admin registers → creates Master Distributor → MD creates Distributor → Distributor creates
 *   Retailers; commission packs; money flows down; KYC; HTTP recharge vendor (success, failure,
 *   pending → callback, pending → status check, admin refund); BBPS; DMT with penny-drop; AEPS
 *   with a fingerprint capture; payout with approval; wallet load through Razorpay (stand-in);
 *   balance request; complaint ticket; partner API with signed callback; reports; access checks.
 *   After every step: ledger total must equal the sum of all wallets.
 *
 * Setup (all local, nothing real is called):
 *   createdb moneymint_e2e   (or: psql -c 'CREATE DATABASE moneymint_e2e')
 *   cd backend && DATABASE_URL=postgresql://postgres:postgres@localhost:5432/moneymint_e2e npx prisma migrate deploy
 *   DATABASE_URL=...moneymint_e2e npx tsx prisma/seed.ts
 *   TARGET=http://localhost:4600/wallet/add-money/webhook node scripts/fake-razorpay.mjs &
 *   DATABASE_URL=...moneymint_e2e PORT=4600 AUTH_RATE_LIMIT=1000 TXN_RATE_LIMIT=1000 ALLOW_PRIVATE_CALLBACKS=true \
 *     RAZORPAY_KEY_ID=rzp_test_KEY RAZORPAY_KEY_SECRET=rzp_secret_123 RAZORPAY_WEBHOOK_SECRET=wh_secret_456 \
 *     RAZORPAY_API_BASE=http://localhost:4200 PUBLIC_API_URL=http://localhost:4600 npx tsx src/index.ts &
 *   API_URL=http://localhost:4600 DATABASE_URL=...moneymint_e2e node scripts/e2e-walkthrough.mjs
 *
 * The script starts its own fake recharge vendor (:4610) and partner-callback receiver (:4630).
 * Set E2E_WAIT_POLLER=1 to also wait (~3 min) for the automatic status check of a pending recharge.
 */
import { spawn } from "node:child_process";
import http from "node:http";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const B = process.env.API_URL || "http://localhost:4600";
const DB = process.env.DATABASE_URL;
if (!DB || !/e2e|test/i.test(DB)) {
  console.error("Set DATABASE_URL to the fresh e2e database (name must contain e2e or test).");
  process.exit(2);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const db = new pg.Client({ connectionString: DB });
await db.connect();

// ---------- helpers ----------
const results = [];
let current = "";
const fails = [];
function check(cond, msg, extra) {
  if (!cond) {
    fails.push(`${current}: ${msg}${extra !== undefined ? ` → ${typeof extra === "string" ? extra : JSON.stringify(extra).slice(0, 300)}` : ""}`);
    console.log(`   ✗ ${msg}`, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : "");
  }
  return cond;
}
async function step(name, fn) {
  current = name;
  const before = fails.length;
  const t = Date.now();
  try {
    await fn();
  } catch (e) {
    check(false, `threw: ${e.message}`);
  }
  const ledger = await ledgerCheck();
  check(ledger.ok, `ledger ${ledger.ledger} != wallets ${ledger.wallets}`);
  const ok = fails.length === before;
  results.push({ name, ok, ms: Date.now() - t });
  console.log(`${ok ? "✔" : "✖"} ${name} (${Date.now() - t} ms)`);
}
async function ledgerCheck() {
  const r = await db.query(`SELECT (SELECT COALESCE(sum(CASE WHEN type='CREDIT' THEN amount ELSE -amount END),0) FROM "LedgerEntry")::text AS l, (SELECT COALESCE(sum(balance),0) FROM "Wallet")::text AS w`);
  return { ok: Number(r.rows[0].l) === Number(r.rows[0].w), ledger: r.rows[0].l, wallets: r.rows[0].w };
}
async function call(method, p, body, token, extraHeaders = {}) {
  const r = await fetch(B + p, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extraHeaders },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  let j;
  try {
    j = JSON.parse(t);
  } catch {
    j = t;
  }
  return { status: r.status, body: j };
}
const expect = (r, status, msg) => check(r.status === status, `${msg} (HTTP ${r.status}, wanted ${status})`, r.body);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ref = (p) => `${p}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
async function bal(token) {
  return Number((await call("GET", "/wallet/balance", undefined, token)).body.balance);
}
async function waitFor(fn, ms = 15000, every = 500) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(every);
  }
  return null;
}
async function txnStatus(token, id) {
  const r = await call("GET", `/recharge/status/${id}`, undefined, token);
  return r.body?.transaction?.status ?? r.body?.status;
}
const near = (a, b) => Math.abs(a - b) < 0.005;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const SAMPLE_PID =
  '<PidData><Resp errCode="0" errInfo="Success" fCount="1" fType="2" nmPoints="38" qScore="72"/>' +
  '<DeviceInfo dpId="FAKE.TEST" rdsId="FAKE.WIN.001" rdsVer="1.0.0" mi="FAKE100" mc="CERT" dc="dc-1"/>' +
  '<Skey ci="20250930">' + "A".repeat(344) + "</Skey><Hmac>" + "B".repeat(64) + '</Hmac><Data type="X">' + "C".repeat(800) + "</Data></PidData>";

// ---------- partner callback receiver ----------
const partnerCallbacks = [];
const receiver = http
  .createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      partnerCallbacks.push({ headers: req.headers, body: b, url: req.url });
      res.end("OK");
    });
  })
  .listen(4630);

const S = {}; // shared state
let vendorProc;

// ================================================================================================
await step("1. Admin registers, funds the platform, creates Master Distributor", async () => {
  let r = await call("POST", "/auth/register", { name: "E2E Admin", phone: "9800000001", password: "admin-pass-1" });
  expect(r, 201, "admin register");
  S.admin = r.body.token;
  r = await call("POST", "/auth/register", { name: "Second Admin", phone: "9800000099", password: "admin-pass-1" });
  check(r.status >= 400, "second /auth/register must be refused once an admin exists", r.status);
  r = await call("POST", "/wallet/self-fund", { amount: 1000000, paymentInfo: "Opening float", reference: "OPEN" }, S.admin);
  check(r.status === 200 || r.status === 201, "self-fund", r.body);
  check(near(await bal(S.admin), 1000000), "admin balance 10 lakh");
  r = await call("POST", "/users", { name: "E2E Master Dist", phone: "9800000002", password: "pass1234", role: "MASTER_DISTRIBUTOR" }, S.admin);
  expect(r, 201, "create MD");
  S.mdId = r.body.user?.id;
});

await step("2. MD creates Distributor, Distributor creates two Retailers (hierarchy rules)", async () => {
  S.md = (await call("POST", "/auth/login", { phone: "9800000002", password: "pass1234" })).body.token;
  let r = await call("POST", "/users", { name: "E2E Distributor", phone: "9800000003", password: "pass1234", role: "DISTRIBUTOR" }, S.md);
  expect(r, 201, "MD creates distributor");
  S.distId = r.body.user?.id;
  r = await call("POST", "/users", { name: "Wrong MD", phone: "9800000009", password: "pass1234", role: "MASTER_DISTRIBUTOR" }, S.md);
  check(r.status >= 400, "MD must not create another MD", r.status);
  S.dist = (await call("POST", "/auth/login", { phone: "9800000003", password: "pass1234" })).body.token;
  for (const [k, phone, name] of [["rt", "9800000011", "E2E Mobile Shop"], ["rt2", "9800000012", "E2E Second Shop"]]) {
    r = await call("POST", "/users", { name, phone, password: "pass1234", role: "RETAILER" }, S.dist);
    expect(r, 201, `distributor creates ${name}`);
    S[`${k}Id`] = r.body.user?.id;
    S[k] = (await call("POST", "/auth/login", { phone, password: "pass1234" })).body.token;
  }
  r = await call("POST", "/users", { name: "Bad", phone: "9800000013", password: "pass1234", role: "RETAILER" }, S.rt);
  check(r.status === 403, "retailer must not create users", r.status);
  r = await call("GET", "/users?scope=downline&page=1", undefined, S.md);
  check(r.body.users?.length === 3, "MD sees whole downline (dist + 2 retailers)", r.body.users?.map((u) => u.phone));
  r = await call("GET", "/users?scope=downline&page=1", undefined, S.admin);
  check(r.body.users?.length === 4, "admin sees all 4 users", r.body.users?.length);
});

await step("3. Commission packs (Retailer 2%, Distributor 2.5%, MD 3% on Jio) assigned", async () => {
  const ops = (await call("GET", "/operators", undefined, S.admin)).body;
  const list = Array.isArray(ops) ? ops : ops.operators;
  S.jio = list.find((o) => o.code === "JIO");
  check(Boolean(S.jio), "Jio operator exists (seed)");
  const mk = async (name, pct) => {
    const p = await call("POST", "/commission-slabs", { name }, S.admin);
    expect(p, 201, `create pack ${name}`);
    const id = p.body.pack?.id ?? p.body.id;
    const s = await call("POST", `/commission-slabs/${id}/slabs`, { operatorId: S.jio.id, commissionType: "PERCENT", value: pct }, S.admin);
    check(s.status === 201 || s.status === 200, `slab ${name}`, s.body);
    return id;
  };
  const pR = await mk("E2E Retailer 2", 2);
  const pD = await mk("E2E Distributor 2.5", 2.5);
  const pM = await mk("E2E MD 3", 3);
  for (const [id, pack] of [[S.mdId, pM], [S.distId, pD], [S.rtId, pR], [S.rt2Id, pR]]) {
    const r = await call("PATCH", `/users/${id}/commission`, { commissionPackId: pack }, S.admin);
    expect(r, 200, "assign pack");
  }
});

await step("4. Money flows down: Admin → MD 3 lakh → Distributor 1 lakh → Retailers 10k each", async () => {
  let r = await call("POST", "/wallet/transfer", { toUserId: S.mdId, amount: 300000, paymentMode: "NEFT" }, S.admin);
  check(r.status === 201, "admin → MD", r.body);
  r = await call("POST", "/wallet/transfer", { toUserId: S.distId, amount: 100000, paymentMode: "NEFT" }, S.md);
  check(r.status === 201, "MD → distributor", r.body);
  for (const id of [S.rtId, S.rt2Id]) {
    r = await call("POST", "/wallet/transfer", { toUserId: id, amount: 10000, paymentMode: "CASH" }, S.dist);
    check(r.status === 201, "distributor → retailer", r.body);
  }
  r = await call("POST", "/wallet/transfer", { toUserId: S.rt2Id, amount: 10, paymentMode: "CASH" }, S.rt);
  check(r.status === 403, "retailer cannot transfer", r.status);
  r = await call("POST", "/wallet/transfer", { toUserId: S.mdId, amount: 10, paymentMode: "CASH" }, S.dist);
  check(r.status >= 400, "distributor cannot send money up to its MD", r.status);
  r = await call("POST", "/wallet/transfer", { toUserId: S.rtId, amount: 999999, paymentMode: "CASH" }, S.dist);
  check(r.status >= 400, "transfer above balance refused", r.status);
  const rb = await bal(S.rt);
  check(near(rb, 10000), "retailer balance 10000", rb);
  // Distributor transfers may pay an automatic commission; the ledger check after the step covers it.
});

await step("5. Retailer KYC: upload documents, submit, admin approves", async () => {
  for (const type of ["PAN_CARD", "AADHAAR_FRONT", "AADHAAR_BACK", "PHOTO"]) {
    const fd = new FormData();
    fd.set("type", type);
    fd.set("file", new Blob([PNG], { type: "image/png" }), `${type}.png`);
    const r = await fetch(`${B}/kyc/documents`, { method: "POST", headers: { Authorization: `Bearer ${S.rt}` }, body: fd });
    check(r.status === 201, `upload ${type}`, r.status);
  }
  let r = await call("POST", "/kyc", { fullName: "E2E Mobile Shop", dateOfBirth: "1990-05-01", aadhaarNumber: "234123412346", panNumber: "ABCDE1234F", address: "12 Market Road, Pune city", pincode: "411001", shopName: "E2E Mobile Shop" }, S.rt);
  check(r.status === 201 || r.status === 200, "submit KYC", r.body);
  const me = await call("GET", "/kyc/me", undefined, S.rt);
  check(!JSON.stringify(me.body).includes("234123412346"), "full Aadhaar never returned to the user");
  r = await call("GET", "/kyc/requests?status=PENDING", undefined, S.admin);
  const list = r.body.requests ?? r.body;
  const req = list.find?.((x) => x.user?.phone === "9800000011" || x.userId === S.rtId);
  check(Boolean(req), "admin sees the pending KYC", list);
  const detail = await call("GET", `/kyc/requests/${req?.id}`, undefined, S.admin);
  check(!JSON.stringify(detail.body).includes("234123412346"), "admin view shows Aadhaar masked");
  r = await call("POST", `/kyc/requests/${req?.id}/approve`, {}, S.md);
  check(r.status === 403, "MD cannot approve KYC", r.status);
  r = await call("POST", `/kyc/requests/${req?.id}/approve`, { remarks: "ok" }, S.admin);
  expect(r, 200, "admin approves KYC");
  const meAfter = await call("GET", "/auth/me", undefined, S.rt);
  check(JSON.stringify(meAfter.body).includes("APPROVED"), "retailer KYC status APPROVED", meAfter.body);
});

await step("6. Admin sets up an HTTP recharge vendor (API Parsing Setting) and routes Jio to it", async () => {
  let r = await call("POST", "/providers", { name: "E2E Fake Vendor", code: "E2EFV", providerType: "RECHARGE", baseUrl: "http://localhost:4610", apiKey: "fake-token-123", apiSecret: "unused" }, S.admin);
  expect(r, 201, "create provider");
  S.vendor = r.body.provider ?? r.body;
  check(!JSON.stringify(r.body).includes("fake-token-123"), "API key not echoed back in full");
  const cfg = {
    memberId: "M1001",
    method: "GET",
    url: "http://localhost:4610/api/recharge?member_id={memberid}&token={apikey}&number={mobile}&amount={amount}&op={opcode}&txnid={txnid}",
    timeoutSeconds: 10,
    statusField: "status",
    successValues: "SUCCESS",
    failureValues: "FAILURE",
    pendingValues: "PENDING",
    opRefField: "opid",
    vendorRefField: "txid",
    messageField: "message",
    statusCheckUrl: "http://localhost:4610/api/status?member_id={memberid}&token={apikey}&txnid={txnid}",
    callbackTxnIdParam: "txnid",
    callbackStatusParam: "status",
    callbackOpRefParam: "opref",
    callbackVendorRefParam: "vendor_txid",
  };
  r = await call("PUT", `/providers/${S.vendor.id}/integration`, { integrationType: "HTTP", httpConfig: cfg }, S.admin);
  expect(r, 200, "save integration");
  r = await call("GET", `/providers/${S.vendor.id}/integration`, undefined, S.admin);
  S.callbackUrl = r.body.callbackUrl;
  check(/\/callback\/provider\/E2EFV\?token=/.test(S.callbackUrl ?? ""), "callback URL issued", S.callbackUrl);
  r = await call("POST", `/providers/${S.vendor.id}/topup-wallet`, { walletSlot: 1, amount: 50000, description: "float" }, S.admin);
  check(r.status === 200 || r.status === 201, "vendor float top-up", r.body);
  r = await call("PUT", `/operators/${S.jio.id}/mappings`, { priority: 1, apiProviderId: S.vendor.id }, S.admin);
  check(r.status === 200 || r.status === 201, "map Jio → vendor as API 1", r.body);
  const mappingId = r.body.mapping?.id ?? r.body.id;
  r = await call("PATCH", `/operators/mappings/${mappingId}`, { providerOperatorCode: "JO", vendorCommissionType: "PERCENT", vendorCommissionValue: 3.5 }, S.admin);
  expect(r, 200, "vendor operator code + margin");
  vendorProc = spawn(process.execPath, ["--import", "tsx", path.join(here, "fake-vendor.ts")], {
    env: { ...process.env, FAKE_VENDOR_PORT: "4610", FAKE_VENDOR_CALLBACK: S.callbackUrl.replace(/^https?:\/\/[^/]+/, B) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  vendorProc.stderr.on("data", (d) => process.stderr.write(`[vendor] ${d}`));
  check(Boolean(await waitFor(() => fetch("http://localhost:4610/api/status").then(() => true).catch(() => false), 15000)), "fake vendor started");
});

await step("7. Recharge SUCCESS: retailer pays ₹98, commission 2% / 0.5% / 0.5% up the chain", async () => {
  const [r0, d0, m0] = [await bal(S.rt), await bal(S.dist), await bal(S.md)];
  const r = await call("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9876500000", amount: 100, clientRef: ref("rc") }, S.rt);
  check(r.status === 201 || r.status === 200, "recharge accepted", r.body);
  const t = r.body.transaction;
  check(t?.status === "SUCCESS", "status SUCCESS", t?.status);
  check(Boolean(t?.providerRefId || t?.operatorRef || t?.opRef), "operator ref stored", t);
  S.successTxn = t;
  const [r1, d1, m1] = [await bal(S.rt), await bal(S.dist), await bal(S.md)];
  check(near(r0 - r1, 98), "retailer net debit ₹98 (100 − 2% commission)", { r0, r1 });
  check(near(d1 - d0, 0.5), "distributor earns ₹0.50", { d0, d1 });
  check(near(m1 - m0, 0.5), "MD earns ₹0.50", { m0, m1 });
  const again = await call("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9876500000", amount: 100, clientRef: t?.clientRef ?? "x" }, S.rt);
  if (t?.clientRef) check(again.body.transaction?.id === t.id && near(await bal(S.rt), r1), "same clientRef → same transaction, no second debit", again.body);
});

await step("8. Recharge FAILED: full refund, no commission", async () => {
  const r0 = await bal(S.rt);
  const r = await call("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9876500001", amount: 51, clientRef: ref("rc") }, S.rt);
  check(["FAILED", "FAILURE"].includes(r.body.transaction?.status) || r.status >= 400, "status FAILED", r.body);
  check(near(await bal(S.rt), r0), "balance unchanged after failure", { r0, now: await bal(S.rt) });
});

await step("9. Recharge PENDING → vendor callback SUCCESS (and duplicate callback ignored)", async () => {
  const r0 = await bal(S.rt);
  const r = await call("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9876500003", amount: 53, clientRef: ref("rc") }, S.rt);
  const t = r.body.transaction;
  check(t?.status === "PENDING", "first PENDING", t?.status);
  check(near(r0 - (await bal(S.rt)), 53), "pending holds the full amount");
  const st = await waitFor(async () => ((await txnStatus(S.rt, t.id)) === "SUCCESS" ? "SUCCESS" : null), 15000);
  check(st === "SUCCESS", "callback settled it SUCCESS", await txnStatus(S.rt, t.id));
  check(near(r0 - (await bal(S.rt)), 53 - 1.06), "commission credited after callback");
  const dup = await fetch(`${S.callbackUrl.replace(/^https?:\/\/[^/]+/, B)}&txnid=${t.id}&status=FAILURE`).then((x) => x.status);
  check(dup === 200 || dup === 409 || dup === 202, "late FAILURE callback answered", dup);
  check((await txnStatus(S.rt, t.id)) === "SUCCESS", "settled transaction stays SUCCESS");
  check(near(r0 - (await bal(S.rt)), 53 - 1.06), "no refund from the late callback");
  const bad = await fetch(`${B}/callback/provider/E2EFV?token=wrong&txnid=${t.id}&status=FAILURE`).then((x) => x.status);
  check(bad === 401 || bad === 403, "callback with a wrong token refused", bad);
});

await step("10. Recharge PENDING → vendor callback FAILURE → automatic refund", async () => {
  const r0 = await bal(S.rt);
  const r = await call("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9876500007", amount: 57, clientRef: ref("rc") }, S.rt);
  const t = r.body.transaction;
  check(t?.status === "PENDING", "PENDING", t?.status);
  const st = await waitFor(async () => ((await txnStatus(S.rt, t.id)) === "FAILED" ? "FAILED" : null), 15000);
  check(st === "FAILED", "callback FAILED", await txnStatus(S.rt, t.id));
  check(near(await bal(S.rt), r0), "refunded in full");
});

await step("11. Recharge PENDING with no callback → admin 'Check status' settles it", async () => {
  const r = await call("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9876500005", amount: 65, clientRef: ref("rc") }, S.rt);
  const t = r.body.transaction;
  check(t?.status === "PENDING", "PENDING", t?.status);
  let c = await call("POST", `/admin/transactions/${t.id}/check-status`, {}, S.admin);
  check(c.status === 200, "check-status before vendor knows", c.body);
  check((await txnStatus(S.rt, t.id)) === "PENDING", "still PENDING while vendor says pending");
  await sleep(10500);
  c = await call("POST", `/admin/transactions/${t.id}/check-status`, {}, S.admin);
  check(c.status === 200, "check-status after 10 s", c.body);
  check((await txnStatus(S.rt, t.id)) === "SUCCESS", "status check found SUCCESS", await txnStatus(S.rt, t.id));
  // One more left alone for the automatic poller (checked at the end with E2E_WAIT_POLLER=1).
  const p = await call("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9876500015", amount: 75, clientRef: ref("rc") }, S.rt);
  S.pollerTxn = p.body.transaction;
  S.pollerStartedAt = Date.now();
});

await step("12. Admin refunds a SUCCESS recharge: commission chain reversed", async () => {
  const [r0, d0, m0] = [await bal(S.rt), await bal(S.dist), await bal(S.md)];
  const r = await call("POST", `/admin/transactions/${S.successTxn.id}/action`, { outcome: "REFUND", remark: "customer complaint" }, S.admin);
  expect(r, 200, "refund action");
  const [r1, d1, m1] = [await bal(S.rt), await bal(S.dist), await bal(S.md)];
  check(near(r1 - r0, 98), "retailer gets back ₹98 (paid amount less its commission)", { r0, r1 });
  check(near(d0 - d1, 0.5) && near(m0 - m1, 0.5), "distributor and MD commission taken back", { d0, d1, m0, m1 });
  const again = await call("POST", `/admin/transactions/${S.successTxn.id}/action`, { outcome: "REFUND" }, S.admin);
  check(again.status >= 400, "second refund refused", again.status);
  check(near(await bal(S.rt), r1), "no double refund");
  const mdTry = await call("POST", `/admin/transactions/${S.successTxn.id}/action`, { outcome: "SUCCESS" }, S.rt);
  check(mdTry.status === 403, "retailer cannot use admin actions", mdTry.status);
});

await step("13. BBPS: fetch bill and pay (mock BBPS vendor)", async () => {
  const f = await call("POST", "/bbps/fetch-bill", { operatorCode: "MSEB", consumerNumber: "123456789" }, S.rt);
  check(f.status === 200, "fetch bill", f.body);
  const amount = Number(f.body.amount ?? f.body.bill?.amount ?? f.body.billAmount ?? 500) || 500;
  const r0 = await bal(S.rt);
  const p = await call("POST", "/bbps/pay", { operatorCode: "MSEB", consumerNumber: "123456789", amount, clientRef: ref("bb") }, S.rt);
  check(p.status === 201 || p.status === 200, "pay bill", p.body);
  const st = p.body.transaction?.status;
  // The Test-mode BBPS vendor fails ~10% of requests on purpose: then the money must come back.
  check(["SUCCESS", "PENDING", "FAILED"].includes(st), "bill settled or pending", st);
  if (st === "FAILED") check(near(await bal(S.rt), r0), "failed bill refunded in full", { r0, now: await bal(S.rt) });
  else check(r0 - (await bal(S.rt)) >= amount - 0.01, "bill amount (+ surcharge) debited", { r0, now: await bal(S.rt), amount });
});

await step("14. DMT: remitter, beneficiary with penny-drop (Test mode), transfer; invalid account blocked", async () => {
  let r = await call("PUT", "/admin/integrations/bank_verify", { mode: "MOCK", name: "Test", config: { feeAmount: 2, requireForDmt: true } }, S.admin);
  expect(r, 200, "bank verification in Test mode, ₹2 fee, required for DMT");
  r = await call("POST", "/dmt/remitters", { name: "Ramesh Customer", mobileNumber: "9876511111" }, S.rt);
  check(r.status === 201 || r.status === 200, "remitter", r.body);
  const rem = r.body.remitter ?? r.body;
  await call("POST", `/dmt/remitters/${rem.id}/verify`, {}, S.rt);
  const r0 = await bal(S.rt);
  r = await call("POST", `/dmt/remitters/${rem.id}/beneficiaries`, { name: "Suresh Kumar", accountNumber: "123456789012", ifsc: "SBIN0001234", bankName: "SBI", verify: true }, S.rt);
  check(r.status === 201 || r.status === 200, "beneficiary added + verified", r.body);
  const ben = r.body.beneficiary ?? r.body;
  check(ben.verified === true, "beneficiary verified at bank", ben);
  check(near(r0 - (await bal(S.rt)), 2), "₹2 verification fee charged");
  r = await call("POST", `/dmt/remitters/${rem.id}/beneficiaries`, { name: "Wrong Account", accountNumber: "123456780000", ifsc: "SBIN0001234", bankName: "SBI", verify: true }, S.rt);
  const bad = r.body.beneficiary ?? r.body;
  r = await call("POST", "/dmt/transfer", { remitterId: rem.id, beneficiaryId: bad.id, amount: 1000, mode: "IMPS", clientRef: ref("dm") }, S.rt);
  check(r.status >= 400, "transfer to an account the bank rejected is refused", r.body);
  const r1 = await bal(S.rt);
  r = await call("POST", "/dmt/transfer", { remitterId: rem.id, beneficiaryId: ben.id, amount: 1000, mode: "IMPS", clientRef: ref("dm") }, S.rt);
  check(r.status === 201 || r.status === 200, "transfer", r.body);
  // The Test-mode DMT vendor fails ~10% of requests on purpose: then the money must come back.
  const dmtStatus = r.body.transaction?.status;
  check(["SUCCESS", "PENDING", "FAILED"].includes(dmtStatus), "DMT settled or pending", dmtStatus);
  if (dmtStatus === "FAILED") check(near(await bal(S.rt), r1), "failed DMT refunded in full", { r1, now: await bal(S.rt) });
  else check(r1 - (await bal(S.rt)) >= 1000, "₹1000 (+ surcharge) debited", { r1, now: await bal(S.rt) });
  const other = await call("GET", `/dmt/remitters/${rem.id}/beneficiaries`, undefined, S.rt2);
  check(other.status === 404 || other.status === 403 || (Array.isArray(other.body.beneficiaries) && other.body.beneficiaries.length === 0), "another retailer cannot see this remitter's beneficiaries", other.body);
});

await step("15. AEPS: outlet activated, fingerprint PID, cash withdrawal credits retailer wallet", async () => {
  let r = await call("PUT", "/admin/integrations/aeps", { mode: "MOCK", name: "Test switch", config: {} }, S.admin);
  expect(r, 200, "AEPS Test mode");
  const body = { aadhaarNumber: "234123412346", bankIin: "607152", bankName: "HDFC Bank", customerMobile: "9876522222", pidData: SAMPLE_PID, amount: 500, clientRef: ref("ae") };
  // Live (HTTP) mode refuses retailers without an outlet id; Test mode allows it (test server).
  r = await call("PUT", `/aeps/outlets/${S.rtId}`, { outletId: "OUT-E2E-1" }, S.admin);
  expect(r, 200, "admin activates outlet");
  const r0 = await bal(S.rt);
  r = await call("POST", "/aeps/withdrawal", { ...body, clientRef: ref("ae") }, S.rt);
  check(r.status === 201, "withdrawal", r.body);
  check(r.body.transaction?.status === "SUCCESS", "SUCCESS", r.body.transaction?.status);
  check(r.body.transaction?.identifier?.endsWith("2346") && !JSON.stringify(r.body).includes("234123412346"), "Aadhaar masked in response");
  check(await bal(S.rt) - r0 >= 500, "₹500 (+ commission) credited to retailer", { r0, now: await bal(S.rt) });
  r = await call("POST", "/aeps/balance-enquiry", { ...body, amount: undefined, clientRef: ref("ae") }, S.rt);
  check(r.status === 201 && r.body.receipt?.balance, "balance enquiry returns bank balance", r.body);
  r = await call("POST", "/aeps/withdrawal", { ...body, pidData: '<PidData><Resp errCode="700" errInfo="Capture timed out"/></PidData>', clientRef: ref("ae") }, S.rt);
  check(r.status === 400, "failed fingerprint capture refused", r.body);
  const dbRow = await db.query(`SELECT count(*)::int AS n FROM "Transaction" WHERE "identifier" LIKE '%234123412346%' OR "metadata"::text LIKE '%234123412346%'`).catch(() => ({ rows: [{ n: 0 }] }));
  check(dbRow.rows[0].n === 0, "full Aadhaar never stored on transactions");
});

await step("16. Payout: retailer withdraws to own bank, admin approves", async () => {
  let r = await call("PUT", "/admin/integrations/payout", { mode: "MOCK", name: "Test payouts", config: { feeType: "FLAT", feeValue: 5, minAmount: 100, maxAmount: 50000, dailyLimit: 100000, approval: "ABOVE", autoApproveUpTo: 500 } }, S.admin);
  expect(r, 200, "payouts Test mode, approval above ₹500");
  r = await call("POST", "/payouts/accounts", { accountNumber: "501234567890", ifsc: "HDFC0000123", holderName: "E2E Mobile Shop" }, S.rt);
  check(r.status === 201, "add own account (penny-drop)", r.body);
  const acc = r.body.account;
  const r0 = await bal(S.rt);
  r = await call("POST", "/payouts", { accountId: acc?.id, amount: 300, mode: "IMPS", clientRef: ref("po") }, S.rt);
  check(r.body.payout?.status === "SUCCESS", "₹300 goes automatically", r.body);
  check(near(r0 - (await bal(S.rt)), 305), "₹300 + ₹5 fee debited");
  const r1 = await bal(S.rt);
  r = await call("POST", "/payouts", { accountId: acc?.id, amount: 2000, mode: "IMPS", clientRef: ref("po") }, S.rt);
  check(r.body.payout?.status === "REQUESTED", "₹2000 waits for approval", r.body);
  check(near(r1 - (await bal(S.rt)), 2005), "held from wallet while waiting");
  const pid = r.body.payout?.id;
  r = await call("POST", `/admin/payouts/${pid}/approve`, {}, S.md);
  check(r.status === 403, "MD cannot approve payouts", r.status);
  r = await call("POST", `/admin/payouts/${pid}/approve`, {}, S.admin);
  check(r.body.payout?.status === "SUCCESS", "admin approves → SUCCESS", r.body);
  r = await call("POST", "/payouts", { accountId: acc?.id, amount: 1500, mode: "IMPS", clientRef: ref("po") }, S.rt);
  const r2 = await bal(S.rt);
  r = await call("POST", `/admin/payouts/${r.body.payout?.id}/reject`, { reason: "Use IMPS later" }, S.admin);
  check(r.body.payout?.status === "REJECTED" && near(await bal(S.rt) - r2, 1505), "reject refunds amount + fee", { r2, now: await bal(S.rt) });
  r = await call("POST", "/payouts", { accountId: acc?.id, amount: 300, mode: "IMPS", clientRef: ref("po") }, S.rt2);
  check(r.status >= 400, "another retailer cannot withdraw to this account", r.status);
});

await step("17. Wallet load through Razorpay (stand-in): checkout + signed webhook, no double credit", async () => {
  const cfg = await call("GET", "/wallet/add-money/config", undefined, S.rt);
  check(cfg.status === 200, "gateway config", cfg.body);
  const o = await call("POST", "/wallet/add-money/order", { amount: 1000 }, S.rt);
  check(o.status === 201, "order created", o.body);
  const orderId = o.body.checkout?.orderId;
  const r0 = await bal(S.rt);
  const forged = await call("POST", "/wallet/add-money/verify", { orderId, paymentId: "pay_fake", signature: "deadbeef" }, S.rt);
  check(forged.status === 400, "forged checkout signature refused", forged.status);
  check(near(await bal(S.rt), r0), "nothing credited for a forged payment");
  const pay = await fetch("http://localhost:4200/test/pay", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderId, webhook: true }) }).then((x) => x.json());
  const v = await call("POST", "/wallet/add-money/verify", { orderId, paymentId: pay.payment_id, signature: pay.signature }, S.rt);
  check(v.status === 200, "checkout verified", v.body);
  await sleep(1000);
  await fetch("http://localhost:4200/test/webhook-again", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paymentId: pay.payment_id }) });
  await sleep(1000);
  const gained = (await bal(S.rt)) - r0;
  check(gained > 990 && gained <= 1000.005, "₹1000 credited once (less gateway charges, if any)", gained);
  const fake = await fetch(`${B}/wallet/add-money/webhook`, { method: "POST", headers: { "Content-Type": "application/json", "X-Razorpay-Signature": "bad" }, body: JSON.stringify({ event: "payment.captured", payload: {} }) }).then((x) => x.status);
  check(fake === 400 || fake === 401, "unsigned webhook refused", fake);
});

await step("18. Balance request: retailer deposits cash, distributor approves (its wallet pays)", async () => {
  const utr = `UTR${Date.now()}`;
  let r = await call("POST", "/balance-requests", { amount: 2500, utrNumber: utr, paymentMode: "CASH" }, S.rt2);
  expect(r, 201, "request");
  const id = r.body.request?.id;
  r = await call("POST", "/balance-requests", { amount: 2500, utrNumber: utr, paymentMode: "CASH" }, S.rt);
  check(r.status >= 400, "same UTR cannot be used twice", r.status);
  const [b0, d0] = [await bal(S.rt2), await bal(S.dist)];
  r = await call("POST", `/balance-requests/${id}/approve`, {}, S.rt);
  check(r.status === 403, "retailer cannot approve", r.status);
  r = await call("POST", `/balance-requests/${id}/approve`, {}, S.dist);
  expect(r, 200, "distributor approves");
  check(near((await bal(S.rt2)) - b0, 2500) && near(d0 - (await bal(S.dist)), 2500), "retailer +2500, distributor −2500", { b0, now: await bal(S.rt2), d0, d1: await bal(S.dist) });
  r = await call("POST", `/balance-requests/${id}/approve`, {}, S.dist);
  check(r.status >= 400, "cannot approve twice", r.status);
});

await step("19. Complaint ticket: retailer raises, admin replies and resolves, other retailer can't read", async () => {
  let r = await call("POST", "/complaints", { subject: "Recharge not received", description: "Customer says the recharge did not arrive", transactionRef: S.successTxn.id }, S.rt);
  expect(r, 201, "complaint raised");
  const c = r.body.complaint;
  r = await call("GET", `/complaints/${c.id}`, undefined, S.rt2);
  check(r.status === 404 || r.status === 403, "other retailer cannot open it", r.status);
  r = await call("POST", `/complaints/team/${c.id}/messages`, { message: "Refund done, please check your wallet." }, S.admin);
  check(r.status === 201, "admin replies", r.body);
  r = await call("PATCH", `/complaints/team/${c.id}`, { status: "RESOLVED" }, S.admin);
  check(r.status === 200, "admin resolves", r.body);
  r = await call("GET", `/complaints/${c.id}`, undefined, S.rt);
  check(r.body.complaint?.status === "RESOLVED" && r.body.messages?.length >= 1, "retailer sees the reply and status", r.body);
  const notes = await call("GET", "/broadcast/my-notifications", undefined, S.rt);
  check(JSON.stringify(notes.body).length > 20, "retailer got notifications", notes.body);
});

await step("20. Partner API user: token + IP whitelist, idempotent recharge, signed callback", async () => {
  let r = await call("POST", "/api-access/users", { userId: S.rt2Id }, S.admin);
  check(r.status === 200 || r.status === 201, "admin enables API access", r.body);
  r = await call("POST", "/api-access/me/token", {}, S.rt2);
  const token = r.body.token;
  check(/^mm_live_/.test(token ?? ""), "token issued once", r.body);
  r = await call("PUT", "/api-access/me", { allowedIps: "127.0.0.1,::1,::ffff:127.0.0.1", callbackUrl: "http://127.0.0.1:4630/cb", callbackMethod: "POST" }, S.rt2);
  expect(r, 200, "IP whitelist + callback URL");
  const secret = (await call("POST", "/api-access/me/callback-secret", {}, S.rt2)).body;
  const p = (q) => fetch(`${B}/api/v1/${q}`, { headers: { "X-Api-Token": token } }).then(async (x) => ({ status: x.status, body: await x.json().catch(() => null) }));
  let x = await p("balance");
  check(x.status === 200, "balance via partner API", x.body);
  const cref = ref("api");
  x = await p(`recharge?operator=JIO&number=9876533333&amount=53&client_ref=${cref}`);
  check(x.status === 200 || x.status === 201, "partner recharge", x.body);
  const x2 = await p(`recharge?operator=JIO&number=9876533333&amount=53&client_ref=${cref}`);
  check(JSON.stringify(x2.body).includes(String(x.body?.txn_id ?? x.body?.data?.txn_id ?? "none")), "same client_ref → same transaction", { a: x.body, b: x2.body });
  const got = await waitFor(() => partnerCallbacks.length > 0, 20000);
  check(Boolean(got), "signed callback delivered to the partner");
  if (got) {
    const h = partnerCallbacks[0].headers;
    check(Object.keys(h).some((k) => /signature/i.test(k)), "callback carries a signature header", Object.keys(h));
  }
  x = await fetch(`${B}/api/v1/balance`, { headers: { "X-Api-Token": "mm_live_wrong" } }).then((y) => y.status);
  check(x === 401, "wrong token refused", x);
  void secret;
});

await step("21. Reports and dashboards answer for admin / MD / distributor; retailer blocked", async () => {
  const paths = ["/dashboard/extended-summary", "/reports/account-summary", "/reports/activation", "/reports/distributor-primary", "/reports/cashback", "/commission-slabs/distribution-report", "/admin/transactions", "/admin/transactions?status=PENDING", "/recharge/stats", "/wallet/ledger", "/admin/payouts"];
  for (const t of [S.admin, S.md, S.dist]) {
    for (const pth of paths) {
      const r = await call("GET", pth, undefined, t);
      check(r.status === 200, `GET ${pth}`, r.status === 200 ? undefined : r.body);
    }
  }
  for (const pth of ["/recharge/profit-report", "/admin/payments", "/admin/system-health", "/admin/integrations/payout", "/providers"]) {
    const r = await call("GET", pth, undefined, S.admin);
    check(r.status === 200, `admin GET ${pth}`, r.status === 200 ? undefined : r.body);
    const m = await call("GET", pth, undefined, S.md);
    check(m.status === 403, `MD blocked from ${pth}`, m.status);
  }
  for (const pth of ["/reports/account-summary", "/admin/transactions", "/providers", "/admin/integrations/payout", "/settings/commissionTdsPercent", "/security/activity-logs", "/messaging/sms/logs", "/users?scope=downline"]) {
    const r = await call("GET", pth, undefined, S.rt);
    check(r.status === 403 || (pth.startsWith("/users") && r.status === 200 && (r.body.users ?? r.body).length === 0), `retailer blocked from ${pth}`, r.status);
  }
  const prov = await call("GET", "/providers", undefined, S.admin);
  check(!JSON.stringify(prov.body).includes("fake-token-123"), "provider list never shows the vendor API key");
  const csv = await fetch(`${B}/admin/transactions/export`, { headers: { Authorization: `Bearer ${S.admin}` } });
  check(csv.status === 200 && /csv/.test(csv.headers.get("content-type") ?? ""), "transactions CSV export", csv.status);
});

await step("22. Distributor sees only its own network; suspended user is locked out immediately", async () => {
  let r = await call("POST", "/users", { name: "Other Distributor", phone: "9800000004", password: "pass1234", role: "DISTRIBUTOR" }, S.md);
  const otherDist = (await call("POST", "/auth/login", { phone: "9800000004", password: "pass1234" })).body.token;
  r = await call("GET", "/users?scope=downline&page=1", undefined, otherDist);
  check((r.body.users ?? []).length === 0, "new distributor sees nobody", r.body.users?.length);
  r = await call("GET", "/admin/transactions", undefined, otherDist);
  check((r.body.transactions ?? r.body.rows ?? []).length === 0, "and none of the other network's transactions", (r.body.transactions ?? []).length);
  r = await call("PATCH", `/users/${S.rtId}/status`, { status: "SUSPENDED" }, otherDist);
  check(r.status === 403 || r.status === 404, "cannot suspend someone outside its network", r.status);
  r = await call("PATCH", `/users/${S.rt2Id}/status`, { status: "SUSPENDED" }, S.dist);
  expect(r, 200, "own distributor suspends retailer 2");
  r = await call("GET", "/wallet/balance", undefined, S.rt2);
  check(r.status === 403 || r.status === 401, "suspended retailer's session stops working", r.status);
  r = await call("POST", "/auth/login", { phone: "9800000012", password: "pass1234" });
  check(r.status === 403 || r.status === 401, "suspended retailer cannot log in", r.status);
  await call("PATCH", `/users/${S.rt2Id}/status`, { status: "ACTIVE" }, S.dist);
});

if (process.env.E2E_WAIT_POLLER === "1" && S.pollerTxn) {
  await step("23. Automatic status check settles a pending recharge with no callback", async () => {
    // Read the database directly: GET /recharge/status would itself trigger a live check.
    const dbStatus = async () => (await db.query(`SELECT status::text AS s FROM "Transaction" WHERE id = $1`, [S.pollerTxn.id])).rows[0]?.s;
    const st = await waitFor(async () => ((await dbStatus()) !== "PENDING" ? "done" : null), 240000, 5000);
    check(Boolean(st), "background poller settled it within 4 minutes", await dbStatus());
  });
}

// ---------- summary ----------
const l = await ledgerCheck();
console.log(`\nLedger ${l.ledger} vs wallets ${l.wallets}: ${l.ok ? "EQUAL" : "MISMATCH"}`);
console.log(`${results.filter((r) => r.ok).length}/${results.length} steps passed`);
if (fails.length) {
  console.log("\nProblems:");
  for (const f of fails) console.log(" - " + f);
}
vendorProc?.kill();
receiver.close();
await db.end();
process.exit(fails.length ? 1 : 0);
