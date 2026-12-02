import crypto from "crypto";
import { prisma } from "../config/prisma";
import { decryptText } from "./crypto";
import { verifyTotp } from "./totp";

/** Roles that must use two-factor login (setting require2faRoles, comma separated). Cached 30 s. */
let policyCache: { at: number; roles: string[] } | null = null;

export async function requiredRoles(): Promise<string[]> {
  if (!policyCache || Date.now() - policyCache.at > 30_000) {
    const s = await prisma.systemSetting.findUnique({ where: { key: "require2faRoles" } });
    policyCache = { at: Date.now(), roles: (s?.value ?? "").split(",").map((r) => r.trim()).filter(Boolean) };
  }
  return policyCache.roles;
}

export function clearPolicyCache() {
  policyCache = null;
}

export const hashRecoveryCode = (code: string) => crypto.createHash("sha256").update(code.replace(/[^a-z0-9]/gi, "").toLowerCase()).digest("hex");

export function newRecoveryCodes() {
  return Array.from({ length: 10 }, () => {
    const s = crypto.randomBytes(5).toString("hex"); // 10 hex chars
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

/**
 * Checks an authenticator code (or a one-time recovery code) for a user with 2FA on and
 * records it atomically, so the same code can't be accepted twice even in parallel.
 */
export async function consumeSecondFactor(userId: string, code: string): Promise<"TOTP" | "RECOVERY" | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { totpEnabled: true, totpSecret: true, totpLastStep: true, totpRecoveryHashes: true } });
  if (!user?.totpEnabled || !user.totpSecret) return null;
  const trimmed = code.trim();
  if (/^\d{6}$/.test(trimmed)) {
    const step = verifyTotp(decryptText(user.totpSecret), trimmed, user.totpLastStep);
    if (step === null) return null;
    const claimed = await prisma.user.updateMany({
      where: { id: userId, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
      data: { totpLastStep: step },
    });
    return claimed.count ? "TOTP" : null;
  }
  const h = hashRecoveryCode(trimmed);
  if (!user.totpRecoveryHashes.includes(h)) return null;
  // Remove exactly this code in one statement: a parallel second use finds nothing to remove,
  // and two different codes used at once can't overwrite each other's removal.
  const removed = await prisma.$executeRaw`UPDATE "User" SET "totpRecoveryHashes" = array_remove("totpRecoveryHashes", ${h}) WHERE id = ${userId} AND ${h} = ANY("totpRecoveryHashes")`;
  return removed ? "RECOVERY" : null;
}
