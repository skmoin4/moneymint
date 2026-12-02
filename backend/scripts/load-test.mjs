/**
 * Load test: how many recharges per second one API server handles, and where it slows down.
 * Runs against a backend on a FRESH database, through the public API only.
 *
 * It creates: admin → 1 MD → DISTRIBUTORS distributors → RETAILERS retailers (spread evenly),
 * commission packs (2% / 2.5% / 3%), funds everyone, and an HTTP vendor (served by this script)
 * that answers after VENDOR_MS milliseconds (95% SUCCESS, 5% FAILURE). Then, for each concurrency
 * level in STEPS, virtual retailers loop for SECONDS seconds: a recharge, and every third loop
 * also wallet balance + transaction history (what the app does after a recharge).
 * At the end it checks: ledger total = sum of wallets, and every accepted recharge exists once.
 *
 *   createdb moneymint_load && DATABASE_URL=.../moneymint_load npx prisma migrate deploy && npx tsx prisma/seed.ts
 *   npm run build
 *   DATABASE_URL=.../moneymint_load PORT=4700 TXN_RATE_LIMIT=1000000 API_RATE_LIMIT=1000000 \
 *     ALLOW_PRIVATE_CALLBACKS=true node dist/index.js > /tmp/load-api.log &
 *   API_URL=http://localhost:4700 DATABASE_URL=.../moneymint_load API_PID=<pid> node scripts/load-test.mjs
 *
 * Options (env): RETAILERS=200 DISTRIBUTORS=10 VENDOR_MS=300 SECONDS=20 STEPS=10,25,50,100,200
 * API_PID (comma-separated for API_WORKERS) / PG (=1) add CPU use of the API processes / all postgres
 * processes to the table (100% = one CPU core).
 */
import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import { execSync } from "node:child_process";
import pg from "pg";

const B = process.env.API_URL || "http://localhost:4700";
const DB = process.env.DATABASE_URL;
if (!DB || !/load|test|e2e/i.test(DB)) {
  console.error("Set DATABASE_URL to the fresh load-test database (name must contain load/test/e2e).");
  process.exit(2);
}
const RETAILERS = Number(process.env.RETAILERS || 200);
const DISTRIBUTORS = Number(process.env.DISTRIBUTORS || 10);
const VENDOR_MS = Number(process.env.VENDOR_MS || 300);
const SECONDS = Number(process.env.SECONDS || 20);
const STEPS = (process.env.STEPS || "10,25,50,100,200").split(",").map(Number);
const API_PIDS = (process.env.API_PID ?? "").split(",").filter(Boolean).map(Number); // comma-separated (cluster workers)
const API_PID = API_PIDS.length ? API_PIDS : null;
const db = new pg.Client({ connectionString: DB });
await db.connect();

// ---------- HTTP helpers (keep-alive, like a real app) ----------
const agent = new http.Agent({ keepAlive: true, maxSockets: 1000 });
function call(method, path, body, token) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const u = new URL(B + path);
    const t0 = performance.now();
    const req = http.request(
      { method, hostname: u.hostname, port: u.port, path: u.pathname + u.search, agent, headers: { "Content-Type": "application/json", "X-Client-Source": "APP", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(data ? { "Content-Length": Buffer.byteLength(data) } : {}) } },
      (res) => {
        let buf = "";
        res.on("data", (d) => (buf += d));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(buf);
          } catch {}
          resolve({ status: res.statusCode, body: json, ms: performance.now() - t0 });
        });
      }
    );
    req.on("error", (e) => resolve({ status: 0, body: { error: e.message }, ms: performance.now() - t0 }));
    if (data) req.write(data);
    req.end();
  });
}
const must = (r, what) => {
  if (r.status >= 300) {
    console.error(`${what} failed: ${r.status} ${JSON.stringify(r.body)}`);
    process.exit(1);
  }
  return r.body;
};

// ---------- Fake vendor with realistic latency ----------
let vendorHits = 0;
const vendor = http
  .createServer((req, res) => {
    vendorHits++;
    const q = new URL(req.url, "http://x").searchParams;
    setTimeout(() => {
      const ok = Math.random() < 0.95;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ status: ok ? "SUCCESS" : "FAILURE", txid: `LV${crypto.randomBytes(4).toString("hex")}`, opid: ok ? `OP${Date.now()}` : "", ref: q.get("txnid") }));
    }, VENDOR_MS);
  })
  .listen(4720);

// ---------- Setup ----------
console.log(`Setup: ${RETAILERS} retailers under ${DISTRIBUTORS} distributors, vendor latency ${VENDOR_MS} ms`);
const t0 = Date.now();
const admin = must(await call("POST", "/auth/register", { name: "Load Admin", phone: "9700000001", password: "load-pass-1" }), "register").token;
must(await call("POST", "/wallet/self-fund", { amount: 100_000_000, paymentInfo: "Load test float" }, admin), "self-fund");
const mdUser = must(await call("POST", "/users", { name: "Load MD", phone: "9700000002", password: "pass1234", role: "MASTER_DISTRIBUTOR" }, admin), "md").user;
const md = must(await call("POST", "/auth/login", { phone: "9700000002", password: "pass1234" }), "md login").token;
must(await call("POST", "/wallet/transfer", { toUserId: mdUser.id, amount: 40_000_000, paymentMode: "NEFT" }, admin), "fund md");

const ops = must(await call("GET", "/operators", undefined, admin), "operators");
const jio = (Array.isArray(ops) ? ops : ops.operators).find((o) => o.code === "JIO");
const mkPack = async (name, pct) => {
  const p = must(await call("POST", "/commission-slabs", { name }, admin), "pack");
  const id = p.pack?.id ?? p.id;
  must(await call("POST", `/commission-slabs/${id}/slabs`, { operatorId: jio.id, commissionType: "PERCENT", value: pct }, admin), "slab");
  return id;
};
const [pR, pD, pM] = [await mkPack("Load R", 2), await mkPack("Load D", 2.5), await mkPack("Load M", 3)];
must(await call("PATCH", `/users/${mdUser.id}/commission`, { commissionPackId: pM }, admin), "md pack");

const retailers = [];
for (let d = 0; d < DISTRIBUTORS; d++) {
  const phone = `97100${String(d).padStart(5, "0")}`;
  const du = must(await call("POST", "/users", { name: `Load Dist ${d}`, phone, password: "pass1234", role: "DISTRIBUTOR" }, md), "dist").user;
  must(await call("PATCH", `/users/${du.id}/commission`, { commissionPackId: pD }, admin), "dist pack");
  const per = Math.ceil(RETAILERS / DISTRIBUTORS);
  must(await call("POST", "/wallet/transfer", { toUserId: du.id, amount: per * 60_000, paymentMode: "NEFT" }, md), "fund dist");
  const dt = must(await call("POST", "/auth/login", { phone, password: "pass1234" }), "dist login").token;
  for (let r = 0; r < per && retailers.length < RETAILERS; r++) {
    const rp = `98${String(d).padStart(3, "0")}${String(r).padStart(5, "0")}`;
    const ru = must(await call("POST", "/users", { name: `Load Shop ${d}-${r}`, phone: rp, password: "pass1234", role: "RETAILER" }, dt), "retailer").user;
    must(await call("PATCH", `/users/${ru.id}/commission`, { commissionPackId: pR }, admin), "retailer pack");
    must(await call("POST", "/wallet/transfer", { toUserId: ru.id, amount: 50_000, paymentMode: "CASH" }, dt), "fund retailer");
    const token = must(await call("POST", "/auth/login", { phone: rp, password: "pass1234" }), "retailer login").token;
    retailers.push({ id: ru.id, token });
  }
}
const prov = must(await call("POST", "/providers", { name: "Load Vendor", code: "LOADV", providerType: "RECHARGE", baseUrl: "http://127.0.0.1:4720", apiKey: "k", apiSecret: "s" }, admin), "provider");
const provId = (prov.provider ?? prov).id;
must(
  await call("PUT", `/providers/${provId}/integration`, {
    integrationType: "HTTP",
    httpConfig: { method: "GET", url: "http://127.0.0.1:4720/r?txnid={txnid}&number={mobile}&amount={amount}", timeoutSeconds: 30, statusField: "status", successValues: "SUCCESS", failureValues: "FAILURE", opRefField: "opid", vendorRefField: "txid" },
  }, admin),
  "integration"
);
must(await call("POST", `/providers/${provId}/topup-wallet`, { walletSlot: 1, amount: 50_000_000 }, admin), "float");
must(await call("PUT", `/operators/${jio.id}/mappings`, { priority: 1, apiProviderId: provId }, admin), "mapping");
console.log(`Setup done in ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);

// ---------- CPU sampling ----------
const ticks = () => {
  const f = (pid) => {
    try {
      const s = fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1].split(" ");
      return Number(s[11]) + Number(s[12]);
    } catch {
      return 0;
    }
  };
  const api = API_PIDS.reduce((sum, pid) => sum + f(pid), 0);
  let pgT = 0;
  if (process.env.PG === "1") {
    for (const pid of execSync("pgrep -f '^postgres' || true").toString().split(/\s+/).filter(Boolean)) pgT += f(pid);
  }
  return { api, pg: pgT };
};
const HZ = 100;

// ---------- Load phases ----------
const pct = (arr, p) => (arr.length ? arr.sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))] : 0);
const accepted = new Set();
const rows = [];
let seq = 0;
for (const C of STEPS) {
  const rc = [];
  const reads = [];
  const codes = {};
  let ok = 0;
  const end = Date.now() + SECONDS * 1000;
  const c0 = ticks();
  const w0 = performance.now();
  const users = Array.from({ length: C }, (_, i) => retailers[i % retailers.length]);
  await Promise.all(
    users.map(async (u, i) => {
      let n = 0;
      while (Date.now() < end) {
        const amount = 10 + Math.floor(Math.random() * 490) + (Math.random() < 0.5 ? 0.5 : 0);
        const clientRef = `ld-${C}-${i}-${++seq}-${crypto.randomBytes(2).toString("hex")}`;
        const r = await call("POST", "/recharge", { operatorCode: "JIO", mobileNumber: `9${String(100000000 + Math.floor(Math.random() * 899999999))}`, amount, clientRef }, u.token);
        codes[r.status] = (codes[r.status] ?? 0) + 1;
        if (r.status === 201) {
          ok++;
          rc.push(r.ms);
          accepted.add(r.body.transaction.id);
        }
        if (++n % 3 === 0) {
          const [a, b] = await Promise.all([call("GET", "/wallet/balance", undefined, u.token), call("GET", "/recharge/history?pageSize=20", undefined, u.token)]);
          reads.push(a.ms, b.ms);
          for (const x of [a, b]) codes[`read ${x.status}`] = (codes[`read ${x.status}`] ?? 0) + 1;
        }
      }
    })
  );
  const secs = (performance.now() - w0) / 1000;
  const c1 = ticks();
  const row = {
    concurrency: C,
    "recharges/s": +(ok / secs).toFixed(1),
    "per min": Math.round((ok / secs) * 60),
    "p50 ms": Math.round(pct(rc, 50)),
    "p95 ms": Math.round(pct(rc, 95)),
    "p99 ms": Math.round(pct(rc, 99)),
    "reads p95 ms": Math.round(pct(reads, 95)),
    errors: Object.entries(codes).filter(([k]) => !/^(201|read 200)$/.test(k)).map(([k, v]) => `${k}:${v}`).join(" ") || "-",
    ...(API_PID ? { "API CPU %": Math.round(((c1.api - c0.api) / HZ / secs) * 100) } : {}),
    ...(process.env.PG === "1" ? { "DB CPU %": Math.round(((c1.pg - c0.pg) / HZ / secs) * 100) } : {}),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}
console.log();
console.table(rows);

// ---------- Integrity ----------
await new Promise((r) => setTimeout(r, 1500));
const l = (await db.query(`SELECT (SELECT sum(CASE WHEN type='CREDIT' THEN amount ELSE -amount END) FROM "LedgerEntry")::text l, (SELECT sum(balance) FROM "Wallet")::text w`)).rows[0];
const txCount = Number((await db.query(`SELECT count(*) FROM "Transaction" WHERE "clientRef" LIKE 'ld-%'`)).rows[0].count);
const dupRefs = Number((await db.query(`SELECT count(*) FROM (SELECT "clientRef" FROM "Transaction" WHERE "clientRef" LIKE 'ld-%' GROUP BY "userId","clientRef" HAVING count(*) > 1) x`)).rows[0].count);
const pending = Number((await db.query(`SELECT count(*) FROM "Transaction" WHERE "clientRef" LIKE 'ld-%' AND status='PENDING'`)).rows[0].count);
console.log(`Ledger ${l.l} vs wallets ${l.w}: ${Number(l.l) === Number(l.w) ? "EQUAL" : "MISMATCH"}`);
console.log(`Accepted recharges ${accepted.size}, rows in DB ${txCount}, duplicate clientRefs ${dupRefs}, still pending ${pending}, vendor calls ${vendorHits}`);
vendor.close();
agent.destroy();
await db.end();
process.exit(Number(l.l) === Number(l.w) && dupRefs === 0 ? 0 : 1);
