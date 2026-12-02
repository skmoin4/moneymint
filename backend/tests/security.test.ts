import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import { prisma } from "../src/config/prisma";
import { totpCode, verifyTotp, base32Encode, currentStep } from "../src/services/totp";
import { isValidAadhaar, nameMatchScore } from "../src/services/kyc/identity";
import { acquireLease } from "../src/services/jobLock";
import { PostgresRateLimitStore } from "../src/middleware/rateLimitStore";
import { safeFetch } from "../src/utils/safeFetch";
import { encryptText, decryptText, encryptBuffer, decryptBuffer } from "../src/services/crypto";
import { api, login, resetDb, seed, startServers, stopServers } from "./helpers";
import { validateEnv } from "../src/config/env";
import { sendRecharge, ProviderDownError } from "../src/services/providerClient";

before(startServers);
after(stopServers);

describe("unit: TOTP, identity, encryption", () => {
  it("TOTP matches the RFC 6238 test vector", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    assert.equal(totpCode(secret, Math.floor(59 / 30)), "287082");
    assert.equal(totpCode(secret, Math.floor(1111111109 / 30)), "081804");
  });

  it("TOTP refuses replay of the same step and accepts ±1 step drift", () => {
    const secret = base32Encode(Buffer.from("abcdefghijklmnopqrst"));
    const step = currentStep();
    assert.equal(verifyTotp(secret, totpCode(secret, step), null), step);
    assert.equal(verifyTotp(secret, totpCode(secret, step), step), null);
    assert.equal(verifyTotp(secret, totpCode(secret, step + 1), step), step + 1);
    assert.equal(verifyTotp(secret, totpCode(secret, step + 5), null), null);
  });

  it("Aadhaar checksum and name matching", () => {
    assert.equal(isValidAadhaar("234567890124"), true);
    assert.equal(isValidAadhaar("234567890123"), false);
    assert.equal(isValidAadhaar("123456789012"), false); // can't start with 1
    assert.equal(nameMatchScore("Rahul Kumar", "RAHUL KUMAR"), 100);
    assert.equal(nameMatchScore("R Kumar", "Rahul Kumar"), 100);
    assert.ok(nameMatchScore("Rahul Kumar", "Someone Else") < 60);
  });

  it("encryption round-trips and detects tampering", () => {
    const c = encryptText("234567890124");
    assert.notEqual(c, encryptText("234567890124")); // random IV
    assert.equal(decryptText(c), "234567890124");
    const blob = encryptBuffer(Buffer.from("document"));
    blob[blob.length - 1] ^= 1;
    assert.throws(() => decryptBuffer(blob));
  });
});

describe("live-server configuration", () => {
  const good = {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://u:p@db/x",
    JWT_SECRET: "a".repeat(32),
    DATA_ENCRYPTION_KEY: "11".repeat(32),
    CORS_ORIGIN: "https://panel.example.in",
    PUBLIC_API_URL: "https://api.example.in",
    TRUST_PROXY: "1",
  };
  it("accepts a complete production config", () => {
    assert.equal(validateEnv(good as NodeJS.ProcessEnv).mode, "production");
  });
  it("refuses test switches and weak secrets on a live server, allows test switches on staging", () => {
    assert.throws(() => validateEnv({ ...good, ENABLE_MOCK_PAYMENTS: "true" } as NodeJS.ProcessEnv), /ENABLE_MOCK_PAYMENTS/);
    assert.throws(() => validateEnv({ ...good, DEV_FIXED_OTP: "123456" } as NodeJS.ProcessEnv), /DEV_FIXED_OTP/);
    assert.throws(() => validateEnv({ ...good, JWT_SECRET: "short" } as NodeJS.ProcessEnv), /JWT_SECRET/);
    assert.throws(() => validateEnv({ ...good, PUBLIC_API_URL: "http://api" } as NodeJS.ProcessEnv), /https/);
    assert.equal(validateEnv({ ...good, NODE_ENV: "staging", ENABLE_MOCK_PAYMENTS: "true", DEV_FIXED_OTP: "123456" } as NodeJS.ProcessEnv).mode, "staging");
  });
  it("a MOCK (simulated) vendor never answers on a live server", async () => {
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await assert.rejects(
        sendRecharge({ id: "x", name: "Mock", code: "MOCK1", integrationType: "MOCK" } as never, { transactionId: "t", mobile: "9800000000", amount: 10, opcode: "JIO" }),
        (e: unknown) => e instanceof ProviderDownError
      );
    } finally {
      process.env.NODE_ENV = before;
    }
  });
});

describe("multi-server safety", () => {
  it("only one server holds a job lease; it passes on after expiry", async () => {
    await prisma.jobLease.deleteMany();
    const wins = await Promise.all(Array.from({ length: 10 }, (_, i) => acquireLease("job", 400, `server-${i}`)));
    assert.equal(wins.filter(Boolean).length, 1);
    const owner = `server-${wins.indexOf(true)}`;
    assert.equal(await acquireLease("job", 400, owner), true); // renew
    assert.equal(await acquireLease("job", 400, "other"), false);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await acquireLease("job", 400, "other"), true);
  });

  it("the shared rate-limit store counts across instances and resets after the window", async () => {
    const a = new PostgresRateLimitStore("t");
    const b = new PostgresRateLimitStore("t");
    a.init({ windowMs: 300 } as never);
    b.init({ windowMs: 300 } as never);
    await a.resetKey("ip1");
    const hits = await Promise.all([a.increment("ip1"), b.increment("ip1"), a.increment("ip1"), b.increment("ip1")]);
    assert.deepEqual(hits.map((h) => h.totalHits).sort(), [1, 2, 3, 4]);
    await new Promise((r) => setTimeout(r, 350));
    assert.equal((await a.increment("ip1")).totalHits, 1);
  });

  it("safeFetch refuses internal addresses at connect time and never follows redirects", async () => {
    const srv = http.createServer((req, res) => {
      if (req.url === "/r") {
        res.writeHead(302, { Location: "http://169.254.169.254/" });
        return res.end();
      }
      res.end("ok");
    });
    await new Promise<void>((ok) => srv.listen(4903, "127.0.0.1", () => ok()));
    try {
      await assert.rejects(safeFetch("http://localhost:4903/"));
      await assert.rejects(safeFetch("http://127.0.0.1:4903/"));
      process.env.ALLOW_PRIVATE_CALLBACKS = "true";
      assert.equal((await safeFetch("http://localhost:4903/r")).status, 302);
    } finally {
      process.env.ALLOW_PRIVATE_CALLBACKS = "false";
      srv.close();
    }
  });
});

describe("API access control", () => {
  let s: Awaited<ReturnType<typeof seed>>;
  beforeEach(async () => {
    await resetDb();
    s = await seed();
  });

  it("a retailer gets 403 on admin and manager endpoints", async () => {
    const rt = await login(s.retailer.phone);
    for (const [m, p] of [
      ["GET", "/providers"],
      ["GET", "/routing-rules"],
      ["GET", "/messaging/sms/gateway"],
      ["GET", "/kyc/settings"],
      ["GET", "/kyc/requests"],
      ["GET", "/admin/transactions"],
      ["POST", "/manual-txn"],
      ["PUT", "/auth/2fa/policy"],
      ["GET", "/api-access/users"],
    ] as const) {
      const r = await api(m, p, m === "GET" ? undefined : {}, rt);
      assert.equal(r.status, 403, `${m} ${p} → ${r.status}`);
    }
  });

  it("no token → 401; a token from before 'log out all devices' → 401", async () => {
    assert.equal((await api("GET", "/wallet/balance")).status, 401);
    const t = await login(s.retailer.phone);
    await api("POST", "/auth/logout-all", {}, t);
    assert.equal((await api("GET", "/wallet/balance", undefined, t)).status, 401);
  });

  it("a suspended user is blocked immediately", async () => {
    const t = await login(s.retailer.phone);
    await prisma.user.update({ where: { id: s.retailer.id }, data: { status: "SUSPENDED" } });
    assert.equal((await api("GET", "/wallet/balance", undefined, t)).status, 403);
  });

  it("'KYC required' blocks money services with KYC_REQUIRED and leaves the wallet alone", async () => {
    await prisma.systemSetting.create({ data: { key: "kycRequiredForServices", value: "true" } });
    const rt = await login(s.retailer.phone);
    const r = await api("POST", "/recharge", { operatorCode: "JIO", mobileNumber: "9800000040", amount: 50 }, rt);
    assert.equal(r.status, 403);
    assert.equal(r.body.code, "KYC_REQUIRED");
    assert.equal(Number((await prisma.wallet.findUniqueOrThrow({ where: { userId: s.retailer.id } })).balance), 1000);
  });

  it("partner callback URLs pointing into our network are refused", async () => {
    await prisma.apiCredential.create({ data: { userId: s.retailer.id, isActive: true, callbackSecret: "test-secret" } });
    const rt = await login(s.retailer.phone);
    for (const url of ["http://localhost/cb", "http://10.0.0.5/cb", "http://169.254.169.254/latest", "http://[::1]/cb"]) {
      const r = await api("PUT", "/api-access/me", { allowedIps: "", callbackUrl: url, callbackMethod: "POST" }, rt);
      assert.equal(r.status, 400, `${url} → ${r.status}`);
    }
  });
});

describe("two-factor login", () => {
  let s: Awaited<ReturnType<typeof seed>>;
  beforeEach(async () => {
    await resetDb();
    s = await seed();
  });

  async function enable(phone: string) {
    const t = await login(phone);
    const setup = await api("POST", "/auth/2fa/setup", {}, t);
    const step = currentStep();
    const on = await api("POST", "/auth/2fa/enable", { code: totpCode(setup.body.secret, step) }, t);
    assert.equal(on.status, 200);
    return { secret: setup.body.secret as string, recovery: on.body.recoveryCodes as string[], step, token: t };
  }

  it("password login then a code; a used code or challenge can't be reused", async () => {
    const { secret, step } = await enable(s.admin.phone);
    const first = await api("POST", "/auth/login", { phone: s.admin.phone, password: "pass1234" });
    assert.equal(first.body.twoFactorRequired, true);
    assert.equal(first.body.token, undefined);
    const replay = await api("POST", "/auth/login/2fa", { challengeId: first.body.challengeId, code: totpCode(secret, step) });
    assert.equal(replay.status, 401); // same step as the enabling code
    const ok = await api("POST", "/auth/login/2fa", { challengeId: first.body.challengeId, code: totpCode(secret, step + 1) });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.token);
    const again = await api("POST", "/auth/login/2fa", { challengeId: first.body.challengeId, code: totpCode(secret, step + 1) });
    assert.equal(again.status, 401);
  });

  it("a recovery code works once, even in parallel", async () => {
    const { recovery } = await enable(s.admin.phone);
    const c1 = (await api("POST", "/auth/login", { phone: s.admin.phone, password: "pass1234" })).body.challengeId;
    const c2 = (await api("POST", "/auth/login", { phone: s.admin.phone, password: "pass1234" })).body.challengeId;
    const [a, b] = await Promise.all([
      api("POST", "/auth/login/2fa", { challengeId: c1, code: recovery[0] }),
      api("POST", "/auth/login/2fa", { challengeId: c2, code: recovery[0] }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 401]);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: s.admin.id } });
    assert.equal(u.totpRecoveryHashes.length, 9);
  });

  it("5 wrong codes end the challenge", async () => {
    const { secret, step } = await enable(s.admin.phone);
    const ch = (await api("POST", "/auth/login", { phone: s.admin.phone, password: "pass1234" })).body.challengeId;
    for (let i = 0; i < 5; i++) await api("POST", "/auth/login/2fa", { challengeId: ch, code: "000000" });
    assert.equal((await api("POST", "/auth/login/2fa", { challengeId: ch, code: totpCode(secret, step + 1) })).status, 401);
  });

  it("required for a role: blocked until set up; admin can't require it without own 2FA", async () => {
    const adminToken = await login(s.admin.phone);
    assert.equal((await api("PUT", "/auth/2fa/policy", { roles: ["ADMIN"] }, adminToken)).status, 400);
    const { token } = await enable(s.admin.phone);
    assert.equal((await api("PUT", "/auth/2fa/policy", { roles: ["ADMIN", "DISTRIBUTOR"] }, token)).status, 200);
    const dt = (await api("POST", "/auth/login", { phone: s.dist.phone, password: "pass1234" })).body;
    assert.equal(dt.user.twoFactorSetupRequired, true);
    const blocked = await api("GET", "/wallet/balance", undefined, dt.token);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, "TWO_FACTOR_SETUP_REQUIRED");
    assert.equal((await api("GET", "/auth/me", undefined, dt.token)).status, 200);
    const setup = await api("POST", "/auth/2fa/setup", {}, dt.token);
    await api("POST", "/auth/2fa/enable", { code: totpCode(setup.body.secret, currentStep()) }, dt.token);
    assert.equal((await api("GET", "/wallet/balance", undefined, dt.token)).status, 200);
    const rt = await login(s.retailer.phone);
    assert.equal((await api("GET", "/wallet/balance", undefined, rt)).status, 200);
  });
});
