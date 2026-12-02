import { prisma } from "../config/prisma";
import { cleanupRateLimits } from "../middleware/rateLimitStore";
import { cleanupSessions } from "./sessions";

/** Deletes short-lived rows nobody needs once expired (runs every 10 min on one server). */
export async function cleanupExpired() {
  const dayAgo = new Date(Date.now() - 24 * 3600_000);
  await cleanupRateLimits();
  await cleanupSessions();
  await prisma.loginChallenge.deleteMany({ where: { expiresAt: { lt: dayAgo } } });
  await prisma.ekycSession.deleteMany({ where: { expiresAt: { lt: dayAgo }, usedAt: null } });
  await prisma.alertEvent.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 30 * 24 * 3600_000) } } });
}
