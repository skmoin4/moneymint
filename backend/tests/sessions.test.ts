import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { prisma } from "../src/config/prisma";
import { api, resetDb, seed, startServers, stopServers } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
before(startServers);
after(stopServers);
beforeEach(async () => {
  await resetDb();
  s = await seed();
});

const loginFull = async (phone = s.retailer.phone) => {
  const r = await api("POST", "/auth/login", { phone, password: "pass1234" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { token: string; refreshToken: string; expiresIn: number };
};
const refresh = (refreshToken: string) => api("POST", "/auth/refresh", { refreshToken });

describe("sessions: access + refresh tokens", () => {
  it("login returns a 30-minute access token and a refresh token; refresh rotates both", async () => {
    const a = await loginFull();
    assert.equal(a.expiresIn, 1800);
    assert.match(a.refreshToken, /^mmr_/);
    const claims = jwt.decode(a.token) as { exp: number; iat: number; sid: string };
    assert.equal(claims.exp - claims.iat, 1800);
    assert.ok(claims.sid);

    const r = await refresh(a.refreshToken);
    assert.equal(r.status, 200);
    assert.notEqual(r.body.refreshToken, a.refreshToken);
    assert.equal((jwt.decode(r.body.token) as { sid: string }).sid, claims.sid, "same session");
    assert.equal((await api("GET", "/wallet/balance", undefined, r.body.token)).status, 200);
    // Only the hash is stored.
    assert.equal(await prisma.refreshToken.count({ where: { tokenHash: a.refreshToken } }), 0);
  });

  it("an expired access token answers TOKEN_EXPIRED", async () => {
    const old = jwt.sign({ userId: s.retailer.id, role: "RETAILER", tokenVersion: 0 }, "test-jwt-secret-0123456789", { expiresIn: -10 });
    const r = await api("GET", "/wallet/balance", undefined, old);
    assert.equal(r.status, 401);
    assert.equal(r.body.code, "TOKEN_EXPIRED");
  });

  it("two refreshes racing: one wins, the other gets 409 and the session survives", async () => {
    const a = await loginFull();
    const [x, y] = await Promise.all([refresh(a.refreshToken), refresh(a.refreshToken)]);
    assert.deepEqual([x.status, y.status].sort(), [200, 409]);
    const winner = x.status === 200 ? x : y;
    assert.equal((await refresh(winner.body.refreshToken)).status, 200);
  });

  it("a replaced refresh token used again later (stolen copy) ends the whole session", async () => {
    const a = await loginFull();
    const b = await refresh(a.refreshToken);
    // Pretend the rotation happened a minute ago (outside the race grace period).
    await prisma.refreshToken.updateMany({ where: { usedAt: { not: null } }, data: { usedAt: new Date(Date.now() - 60_000) } });
    const thief = await refresh(a.refreshToken);
    assert.equal(thief.status, 401);
    assert.equal(thief.body.code, "SESSION_EXPIRED");
    // The legitimate holder is logged out too — both refresh and access tokens.
    assert.equal((await refresh(b.body.refreshToken)).status, 401);
    assert.equal((await api("GET", "/wallet/balance", undefined, b.body.token)).status, 401);
    assert.equal(await prisma.activityLog.count({ where: { action: "SESSION_REUSE_DETECTED" } }), 1);
  });

  it("logout ends this device only; logout-all and password change end every device", async () => {
    const phone = await loginFull();
    const web = await loginFull();
    assert.equal((await api("POST", "/auth/logout", { refreshToken: phone.refreshToken })).status, 200);
    assert.equal((await refresh(phone.refreshToken)).status, 401);
    assert.equal((await api("GET", "/wallet/balance", undefined, phone.token)).status, 401, "access token of the logged-out session stops at once");
    assert.equal((await api("GET", "/wallet/balance", undefined, web.token)).status, 200, "other device unaffected");

    const third = await loginFull();
    const ch = await api("POST", "/auth/password/change", { currentPassword: "pass1234", newPassword: "newpass5678" }, web.token);
    assert.equal(ch.status, 200);
    assert.ok(ch.body.refreshToken, "the device that changed the password gets a fresh session");
    assert.equal((await refresh(third.refreshToken)).status, 401);
    assert.equal((await refresh(web.refreshToken)).status, 401);
    assert.equal((await refresh(ch.body.refreshToken)).status, 200);

    await api("POST", "/auth/logout-all", undefined, ch.body.token);
    const sessions = await prisma.refreshToken.count({ where: { userId: s.retailer.id, revokedAt: null } });
    assert.equal(sessions, 0);
  });

  it("active sessions: listed per device, the current one marked, another one signed out", async () => {
    const phoneR = await api("POST", "/auth/login", { phone: s.retailer.phone, password: "pass1234" });
    const phone = phoneR.body;
    const webR = await fetch("http://127.0.0.1:4901/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Client-Source": "WEB", "X-Device-Name": "Shop PC" },
      body: JSON.stringify({ phone: s.retailer.phone, password: "pass1234" }),
    });
    const web = await webR.json();
    const list = await api("GET", "/auth/sessions", undefined, web.token);
    assert.equal(list.body.sessions.length, 2);
    const mine = list.body.sessions.find((x: { current: boolean }) => x.current);
    assert.equal(mine.deviceName, "Shop PC");
    assert.equal(mine.source, "WEB");
    const other = list.body.sessions.find((x: { current: boolean }) => !x.current);
    assert.equal((await api("DELETE", `/auth/sessions/${other.id}`, undefined, web.token)).status, 200);
    assert.equal((await api("GET", "/wallet/balance", undefined, phone.token)).status, 401);
    assert.equal((await refresh(phone.refreshToken)).status, 401);
    // Can't touch another user's session.
    const other2 = await loginFull(s.retailer2.phone);
    const sid2 = (jwt.decode(other2.token) as { sid: string }).sid;
    assert.equal((await api("DELETE", `/auth/sessions/${sid2}`, undefined, web.token)).status, 404);
  });

  it("refresh is refused for a suspended user, an expired token and garbage", async () => {
    const a = await loginFull();
    await prisma.user.update({ where: { id: s.retailer.id }, data: { status: "SUSPENDED" } });
    assert.equal((await refresh(a.refreshToken)).status, 403);
    await prisma.user.update({ where: { id: s.retailer.id }, data: { status: "ACTIVE" } });
    await prisma.refreshToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await refresh(a.refreshToken)).status, 401);
    assert.equal((await refresh("mmr_" + "x".repeat(40))).status, 401);
    assert.equal((await api("POST", "/auth/refresh", {})).status, 400);
  });

  it("tokens from before sessions (no sid) keep working until they expire", async () => {
    const legacy = jwt.sign({ userId: s.retailer.id, role: "RETAILER", tokenVersion: 0 }, "test-jwt-secret-0123456789", { expiresIn: 600 });
    assert.equal((await api("GET", "/wallet/balance", undefined, legacy)).status, 200);
  });
});
