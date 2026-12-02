import crypto from "crypto";
import type { Request } from "express";
import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import { signToken, ACCESS_TOKEN_SECONDS } from "../utils/jwt";
import { requestSource } from "../utils/requestSource";
import { logActivity } from "../utils/activityLog";

/**
 * Login sessions: a short-lived access JWT (default 30 min) plus a refresh token that lasts
 * REFRESH_TOKEN_DAYS (default 30) from its last use and at most REFRESH_MAX_DAYS (default 90)
 * from the login. Every refresh replaces the refresh token (rotation). If a replaced token is
 * presented again later — someone copied it — the whole session is revoked.
 *
 * A session ends when: the user logs out of it, revokes it from "Active sessions", logs out of
 * all devices, changes/resets the password, has 2FA reset (all bump User.tokenVersion), or is
 * suspended.
 */
const REFRESH_DAYS = Number(process.env.REFRESH_TOKEN_DAYS) || 30;
const MAX_DAYS = Number(process.env.REFRESH_MAX_DAYS) || 90;
const DAY = 24 * 3600_000;
/** Two refreshes racing from one device (two tabs, two requests): the loser is told to retry. */
const RACE_GRACE_MS = 30_000;

const hash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
const newRefreshToken = () => `mmr_${crypto.randomBytes(32).toString("base64url")}`;

type SessionUser = { id: string; role: string; tokenVersion: number };

function deviceInfo(req: Request) {
  const name = (req.header("x-device-name") ?? "").replace(/[^\w .,()+\-/]/g, "").slice(0, 80);
  return {
    source: requestSource(req),
    deviceName: name || null,
    userAgent: (req.headers["user-agent"] ?? "").slice(0, 300) || null,
    ipAddress: req.ip ?? null,
  };
}

/** Starts a new session (login). Returns what the client stores. */
export async function issueSession(req: Request, user: SessionUser) {
  const familyId = crypto.randomUUID();
  const refreshToken = newRefreshToken();
  const now = new Date();
  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      familyId,
      tokenHash: hash(refreshToken),
      tokenVersion: user.tokenVersion,
      familyCreatedAt: now,
      expiresAt: new Date(now.getTime() + Math.min(REFRESH_DAYS, MAX_DAYS) * DAY),
      ...deviceInfo(req),
    },
  });
  return {
    token: signToken({ userId: user.id, role: user.role, tokenVersion: user.tokenVersion, sid: familyId }),
    refreshToken,
    expiresIn: ACCESS_TOKEN_SECONDS,
  };
}

async function revokeFamily(familyId: string, reason: string) {
  await prisma.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: reason } });
}

/** POST /auth/refresh: swaps a refresh token for a new access token + refresh token. */
export async function refreshSession(req: Request, presented: string) {
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: hash(presented) } });
  const invalid = () => new HttpError(401, "Your session has ended. Please log in again.", "SESSION_EXPIRED");
  if (!row || row.revokedAt) throw invalid();

  if (row.usedAt) {
    if (Date.now() - row.usedAt.getTime() < RACE_GRACE_MS) {
      throw new HttpError(409, "This session was just refreshed by another request — use the newest token.", "REFRESH_TOKEN_ROTATED");
    }
    // An old, already-replaced token came back: it was copied. End the session everywhere.
    await revokeFamily(row.familyId, "reuse detected");
    await logActivity(req, "SESSION_REUSE_DETECTED", { userId: row.userId, details: `session ${row.familyId.slice(0, 8)} revoked` });
    throw invalid();
  }

  const now = Date.now();
  const familyEnd = row.familyCreatedAt.getTime() + MAX_DAYS * DAY;
  if (row.expiresAt.getTime() <= now || familyEnd <= now) throw invalid();

  const user = await prisma.user.findUnique({ where: { id: row.userId }, select: { id: true, role: true, tokenVersion: true, status: true } });
  if (!user || user.tokenVersion !== row.tokenVersion) throw invalid();
  if (user.status !== "ACTIVE") throw new HttpError(403, `Your account is ${user.status.toLowerCase()}. Contact your distributor.`);

  const refreshToken = newRefreshToken();
  await prisma.$transaction(async (tx) => {
    // Claim the old token: of two parallel refreshes only one wins.
    const claimed = await tx.refreshToken.updateMany({ where: { id: row.id, usedAt: null, revokedAt: null }, data: { usedAt: new Date() } });
    if (claimed.count === 0) {
      throw new HttpError(409, "This session was just refreshed by another request — use the newest token.", "REFRESH_TOKEN_ROTATED");
    }
    const next = await tx.refreshToken.create({
      data: {
        userId: row.userId,
        familyId: row.familyId,
        tokenHash: hash(refreshToken),
        tokenVersion: row.tokenVersion,
        familyCreatedAt: row.familyCreatedAt,
        expiresAt: new Date(Math.min(now + REFRESH_DAYS * DAY, familyEnd)),
        ...deviceInfo(req),
        // Keep the device name given at login when this request doesn't send one.
        deviceName: deviceInfo(req).deviceName ?? row.deviceName,
      },
    });
    await tx.refreshToken.update({ where: { id: row.id }, data: { replacedById: next.id } });
  });
  return {
    token: signToken({ userId: user.id, role: user.role, tokenVersion: user.tokenVersion, sid: row.familyId }),
    refreshToken,
    expiresIn: ACCESS_TOKEN_SECONDS,
  };
}

/** POST /auth/logout: ends the session the refresh token belongs to (silently if unknown). */
export async function endSession(presented: string) {
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: hash(presented) }, select: { familyId: true } });
  if (row) await revokeFamily(row.familyId, "logged out");
}

/** Active sessions (one per device) of a user, newest activity first. */
export async function listSessions(userId: string, currentSid?: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { tokenVersion: true } });
  const rows = await prisma.refreshToken.findMany({
    where: { userId, usedAt: null, revokedAt: null, tokenVersion: user.tokenVersion, expiresAt: { gt: new Date() }, familyCreatedAt: { gt: new Date(Date.now() - MAX_DAYS * DAY) } },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((r) => ({
    id: r.familyId,
    source: r.source,
    deviceName: r.deviceName,
    userAgent: r.userAgent,
    ipAddress: r.ipAddress,
    loggedInAt: r.familyCreatedAt,
    lastActiveAt: r.createdAt,
    expiresAt: r.expiresAt,
    current: r.familyId === currentSid,
  }));
}

/** Signs one of the user's own sessions out; its access token stops working at once. */
export async function revokeSession(userId: string, familyId: string) {
  const r = await prisma.refreshToken.updateMany({ where: { userId, familyId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: "signed out from another device" } });
  if (r.count === 0) throw new HttpError(404, "Session not found");
}

/** For "log out of all devices": tidy the session list (tokenVersion already ends them). */
export async function revokeAllSessions(userId: string, reason: string) {
  await prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: reason } });
}

/** True when the session behind an access token was signed out (checked on every request). */
export async function isSessionRevoked(sid: string) {
  const live = await prisma.refreshToken.findFirst({ where: { familyId: sid, revokedAt: null }, select: { id: true } });
  return !live;
}

/** Cleanup job: rows nobody can use any more. */
export async function cleanupSessions() {
  const cutoff = new Date(Date.now() - 7 * DAY);
  await prisma.refreshToken.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }, { usedAt: { lt: cutoff } }] } });
}
