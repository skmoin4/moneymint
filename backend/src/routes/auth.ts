import { Router, type Request, type Response } from "express";
import QRCode from "qrcode";
import bcrypt from "bcrypt";
import crypto from "crypto";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { endSession, issueSession, listSessions, refreshSession, revokeAllSessions, revokeSession } from "../services/sessions";
import { authenticate } from "../middleware/auth";
import { logActivity } from "../utils/activityLog";
import { isIpAllowedForAdmin } from "../middleware/ipWhitelist";
import { sendSms } from "../services/sms";
import { HttpError } from "../utils/httpError";
import { generateReferralCode } from "../utils/referral";
import { authLimiter, otpSendIpLimiter, otpSendLimiter } from "../middleware/rateLimiters";
import { checkPin } from "../middleware/requirePin";
import { encryptText, decryptText } from "../services/crypto";
import { newTotpSecret, otpauthUrl, verifyTotp } from "../services/totp";
import { clearPolicyCache, consumeSecondFactor, hashRecoveryCode, newRecoveryCodes, requiredRoles } from "../services/twoFactor";

export const authRouter = Router();

/** The user object returned at login — apiEnabled lets the panel show the API menus. */
async function sessionUser(user: { id: string; name: string; phone: string; role: string; totpEnabled?: boolean }) {
  const [cred, roles] = await Promise.all([
    prisma.apiCredential.findUnique({ where: { userId: user.id }, select: { isActive: true } }),
    requiredRoles(),
  ]);
  const twoFactorEnabled = Boolean(user.totpEnabled);
  return {
    id: user.id,
    name: user.name,
    phone: user.phone,
    role: user.role,
    apiEnabled: Boolean(cred?.isActive),
    twoFactorEnabled,
    // The admin requires 2FA for this role and it isn't set up yet: only the 2FA setup works.
    twoFactorSetupRequired: !twoFactorEnabled && roles.includes(user.role),
  };
}

const CHALLENGE_MINUTES = 5;
const CHALLENGE_MAX_ATTEMPTS = 5;

/**
 * Last step of a password or OTP login. With two-factor login on, no session yet: the client
 * gets a challenge id and must send the authenticator code to POST /auth/login/2fa.
 */
async function finishLogin(
  req: Request,
  res: Response,
  user: { id: string; name: string; phone: string; role: string; tokenVersion: number; totpEnabled: boolean },
  via: "PASSWORD" | "OTP"
) {
  if (user.totpEnabled) {
    const challenge = await prisma.loginChallenge.create({
      data: { userId: user.id, via, expiresAt: new Date(Date.now() + CHALLENGE_MINUTES * 60_000) },
    });
    await logActivity(req, "LOGIN_2FA_PENDING", { userId: user.id, details: `via ${via}` });
    return res.json({ twoFactorRequired: true, challengeId: challenge.id, expiresInSeconds: CHALLENGE_MINUTES * 60 });
  }
  await logActivity(req, "LOGIN_SUCCESS", { userId: user.id, details: via === "OTP" ? "via OTP" : undefined });
  res.json({ ...(await issueSession(req, user)), user: await sessionUser(user) });
}

const registerSchema = z.object({
  name: z.string().min(2),
  phone: z.string().min(10).max(15),
  email: z.string().email().optional(),
  password: z.string().min(6),
});

// Bootstrap-only: creates the very first ADMIN account for a fresh deployment.
// Once an ADMIN exists, this closes — all further users must be created via
// the authenticated, hierarchy-checked POST /users endpoint.
authRouter.post("/register", authLimiter, async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { name, phone, email, password } = parsed.data;

  const existingAdmin = await prisma.user.findFirst({ where: { role: "ADMIN" } });
  if (existingAdmin) {
    return res
      .status(403)
      .json({ error: "Registration is closed. Contact your administrator for an account." });
  }

  const existing = await prisma.user.findUnique({ where: { phone } });
  if (existing) {
    return res.status(409).json({ error: "Phone already registered" });
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const referralCode = await generateReferralCode();

  const user = await prisma.$transaction(async (tx) => {
    const createdUser = await tx.user.create({
      data: { name, phone, email, passwordHash, role: "ADMIN", referralCode },
    });
    await tx.wallet.create({
      data: { userId: createdUser.id, balance: 0 },
    });
    return createdUser;
  });

  res.status(201).json({
    ...(await issueSession(req, user)),
    user: await sessionUser(user),
  });
});

const loginSchema = z.object({
  phone: z.string().min(10).max(15),
  password: z.string().min(6),
});

const ACCOUNT_MAX_FAILURES = 10;
const ACCOUNT_LOCK_MINUTES = 15;
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

authRouter.post("/login", authLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { phone, password } = parsed.data;

  const user = await prisma.user.findUnique({ where: { phone } });
  if (!user) {
    // Same work as a real check, so response time doesn't reveal which numbers have accounts.
    await bcrypt.compare(password, DUMMY_HASH);
    await logActivity(req, "LOGIN_FAILED", { details: `Unknown phone: ${phone}` });
    return res.status(401).json({ error: "Invalid phone or password" });
  }

  // Per-account limit on top of the per-IP one: guessing one account's password from many
  // IPs is stopped too. OTP login (to the registered phone) still works meanwhile.
  const recentFailures = await prisma.activityLog.count({
    where: { userId: user.id, action: "LOGIN_FAILED", details: "Wrong password", createdAt: { gt: new Date(Date.now() - ACCOUNT_LOCK_MINUTES * 60_000) } },
  });
  if (recentFailures >= ACCOUNT_MAX_FAILURES) {
    await logActivity(req, "LOGIN_BLOCKED", { userId: user.id, details: "Too many wrong passwords" });
    return res.status(429).json({ error: `Too many wrong passwords for this account. Try again in ${ACCOUNT_LOCK_MINUTES} minutes or log in with OTP.` });
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    await logActivity(req, "LOGIN_FAILED", { userId: user.id, details: "Wrong password" });
    return res.status(401).json({ error: "Invalid phone or password" });
  }
  if (user.status !== "ACTIVE") {
    await logActivity(req, "LOGIN_FAILED", { userId: user.id, details: `Account ${user.status}` });
    return res.status(403).json({ error: `Your account is ${user.status.toLowerCase()}. Contact your distributor.` });
  }

  // Only the admin-panel login is ever subject to IP restriction — the retailer/consumer
  // app logs in from cell networks nationwide and must never be geo-restricted.
  if (user.role === "ADMIN") {
    const { allowed, ip } = await isIpAllowedForAdmin(req);
    if (!allowed) {
      await logActivity(req, "LOGIN_FAILED", { userId: user.id, details: `Blocked IP: ${ip}` });
      return res.status(403).json({ error: `Access denied from this IP address (${ip}).` });
    }
  }

  return finishLogin(req, res, user, "PASSWORD");
});

const OTP_TTL_MINUTES = 5;
const OTP_MAX_ATTEMPTS = 5;
const OTP_REQUEST_COOLDOWN_SECONDS = 45;

// DEV_FIXED_OTP lets an external app developer log in on a test server while SMS isn't
// connected. Ignored when NODE_ENV=production, so it can never weaken a live server.
const FIXED_OTP =
  process.env.NODE_ENV !== "production" && /^\d{6}$/.test(process.env.DEV_FIXED_OTP ?? "") ? process.env.DEV_FIXED_OTP! : null;
if (FIXED_OTP) console.warn("DEV_FIXED_OTP is set: every OTP is", FIXED_OTP, "(development only)");

/**
 * Sends an OTP SMS. If the gateway refuses, the OTP is discarded (so the 45 s resend
 * cooldown doesn't block an immediate retry) and the client gets a clear error instead of
 * a "sent" that never arrives.
 */
async function deliverOtp(phone: string, purpose: "LOGIN_OTP" | "PASSWORD_RESET_OTP" | "PIN_RESET_OTP", otp: string, otpRequestId: string) {
  const result = await sendSms(phone, purpose, { otp, minutes: OTP_TTL_MINUTES });
  if (!result.ok) {
    await prisma.otpRequest.delete({ where: { id: otpRequestId } }).catch(() => null);
    throw new HttpError(502, "Could not send the OTP right now. Please try again in a moment.");
  }
}

function generateOtp() {
  return FIXED_OTP ?? String(crypto.randomInt(100000, 999999));
}

const otpRequestSchema = z.object({ phone: z.string().min(10).max(15) });

// Consumer-app login channel: mobile number + OTP, no password. Distinct from the
// admin panel's phone+password login, but issues the same kind of session token —
// the app and the admin panel are two clients of the same account system.
authRouter.post("/otp/request", otpSendIpLimiter, otpSendLimiter, async (req, res) => {
  const parsed = otpRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const { phone } = parsed.data;

  const user = await prisma.user.findUnique({ where: { phone } });
  if (!user) {
    throw new HttpError(404, "This phone number isn't registered. Contact your distributor for an account.");
  }
  if (user.status !== "ACTIVE") {
    throw new HttpError(403, `Your account is ${user.status.toLowerCase()}. Contact your distributor.`);
  }

  const recent = await prisma.otpRequest.findFirst({
    where: { phone, createdAt: { gte: new Date(Date.now() - OTP_REQUEST_COOLDOWN_SECONDS * 1000) } },
    orderBy: { createdAt: "desc" },
  });
  if (recent) {
    throw new HttpError(429, `Please wait before requesting another OTP.`);
  }

  const otp = generateOtp();
  const otpHash = await bcrypt.hash(otp, 10);
  const created = await prisma.otpRequest.create({
    data: {
      phone,
      otpHash,
      purpose: "LOGIN",
      expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000),
    },
  });

  await deliverOtp(phone, "LOGIN_OTP", otp, created.id);

  res.json({ sent: true, expiresInSeconds: OTP_TTL_MINUTES * 60 });
});

const otpVerifySchema = z.object({ phone: z.string().min(10).max(15), otp: z.string().length(6) });

authRouter.post("/otp/verify", authLimiter, async (req, res) => {
  const parsed = otpVerifySchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const { phone, otp } = parsed.data;

  const user = await prisma.user.findUnique({ where: { phone } });
  if (!user) {
    return res.status(401).json({ error: "Invalid phone number or OTP" });
  }

  const otpRequest = await prisma.otpRequest.findFirst({
    where: { phone, purpose: "LOGIN", consumed: false, expiresAt: { gte: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (!otpRequest || otpRequest.attempts >= OTP_MAX_ATTEMPTS) {
    await logActivity(req, "LOGIN_FAILED", { userId: user.id, details: "OTP expired or too many attempts" });
    return res.status(401).json({ error: "OTP expired or invalid. Please request a new one." });
  }

  const valid = await bcrypt.compare(otp, otpRequest.otpHash);
  if (!valid) {
    await prisma.otpRequest.update({ where: { id: otpRequest.id }, data: { attempts: { increment: 1 } } });
    await logActivity(req, "LOGIN_FAILED", { userId: user.id, details: "Wrong OTP" });
    return res.status(401).json({ error: "Invalid phone number or OTP" });
  }

  if (user.role === "ADMIN") {
    const { allowed, ip } = await isIpAllowedForAdmin(req);
    if (!allowed) {
      await logActivity(req, "LOGIN_FAILED", { userId: user.id, details: `Blocked IP: ${ip}` });
      return res.status(403).json({ error: `Access denied from this IP address (${ip}).` });
    }
  }

  // Consume atomically: two parallel verifies with the same OTP can't both log in.
  const consumed = await prisma.otpRequest.updateMany({ where: { id: otpRequest.id, consumed: false }, data: { consumed: true } });
  if (consumed.count === 0) return res.status(401).json({ error: "OTP expired or invalid. Please request a new one." });
  return finishLogin(req, res, user, "OTP");
});

const twoFactorLoginSchema = z.object({ challengeId: z.string().uuid(), code: z.string().trim().min(6).max(20) });

// Second login step: the authenticator code (or a one-time recovery code).
authRouter.post("/login/2fa", authLimiter, async (req, res) => {
  const parsed = twoFactorLoginSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, "Enter the 6-digit code from your authenticator app");
  const challenge = await prisma.loginChallenge.findUnique({ where: { id: parsed.data.challengeId } });
  if (!challenge || challenge.usedAt || challenge.expiresAt < new Date()) {
    throw new HttpError(401, "This login has expired. Please log in again.");
  }
  const counted = await prisma.loginChallenge.updateMany({
    where: { id: challenge.id, usedAt: null, attempts: { lt: CHALLENGE_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count === 0) throw new HttpError(401, "Too many wrong codes. Please log in again.");
  const user = await prisma.user.findUnique({ where: { id: challenge.userId } });
  if (!user || user.status !== "ACTIVE") throw new HttpError(401, "This login has expired. Please log in again.");

  const kind = await consumeSecondFactor(user.id, parsed.data.code);
  if (!kind) {
    await logActivity(req, "LOGIN_FAILED", { userId: user.id, details: "Wrong 2FA code" });
    const left = CHALLENGE_MAX_ATTEMPTS - challenge.attempts - 1;
    throw new HttpError(401, left > 0 ? `Wrong code. ${left} attempt(s) left.` : "Too many wrong codes. Please log in again.", "TWO_FACTOR_INVALID");
  }
  const used = await prisma.loginChallenge.updateMany({ where: { id: challenge.id, usedAt: null }, data: { usedAt: new Date() } });
  if (used.count === 0) throw new HttpError(401, "This login has expired. Please log in again.");
  await logActivity(req, "LOGIN_SUCCESS", { userId: user.id, details: `via ${challenge.via} + ${kind === "TOTP" ? "authenticator" : "recovery code"}` });
  const session = await issueSession(req, user);
  const fresh = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { totpRecoveryHashes: true } });
  res.json({ ...session, user: await sessionUser(user), ...(kind === "RECOVERY" ? { recoveryCodesLeft: fresh.totpRecoveryHashes.length } : {}) });
});

// ---- Two-factor login management -------------------------------------------------------

authRouter.get("/2fa/status", authenticate, async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.userId }, select: { totpEnabled: true, totpRecoveryHashes: true, role: true } });
  const roles = await requiredRoles();
  res.json({ enabled: user.totpEnabled, recoveryCodesLeft: user.totpRecoveryHashes.length, requiredForMyRole: roles.includes(user.role), requiredRoles: roles });
});

// Step 1: a new secret (shown as a QR code). Not active until confirmed with a code.
authRouter.post("/2fa/setup", authenticate, async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.userId }, select: { phone: true, totpEnabled: true } });
  if (user.totpEnabled) throw new HttpError(409, "Two-factor login is already on");
  const secret = newTotpSecret();
  await prisma.user.update({ where: { id: req.user!.userId }, data: { totpPendingSecret: encryptText(secret) } });
  const url = otpauthUrl(secret, user.phone);
  res.json({ secret, otpauthUrl: url, qrDataUrl: await QRCode.toDataURL(url, { width: 220, margin: 1 }) });
});

const codeSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code") });

// Step 2: confirm with the first code → on; returns 10 one-time recovery codes (shown once).
authRouter.post("/2fa/enable", authenticate, async (req, res) => {
  const parsed = codeSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.userId }, select: { totpEnabled: true, totpPendingSecret: true } });
  if (user.totpEnabled) throw new HttpError(409, "Two-factor login is already on");
  if (!user.totpPendingSecret) throw new HttpError(400, "Start the setup first");
  const secret = decryptText(user.totpPendingSecret);
  const step = verifyTotp(secret, parsed.data.code, null);
  if (step === null) throw new HttpError(400, "Wrong code — check the time on your phone and try again");
  const codes = newRecoveryCodes();
  await prisma.user.update({
    where: { id: req.user!.userId },
    data: { totpEnabled: true, totpSecret: user.totpPendingSecret, totpPendingSecret: null, totpLastStep: step, totpRecoveryHashes: codes.map(hashRecoveryCode) },
  });
  await logActivity(req, "TWO_FACTOR_ENABLED", { userId: req.user!.userId });
  res.json({ enabled: true, recoveryCodes: codes });
});

const disableSchema = z.object({ password: z.string().min(1), code: z.string().trim().min(6).max(20) });

authRouter.post("/2fa/disable", authenticate, async (req, res) => {
  const parsed = disableSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, "Password and a current code are required");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.userId } });
  if (!user.totpEnabled) throw new HttpError(409, "Two-factor login is not on");
  if ((await requiredRoles()).includes(user.role)) throw new HttpError(403, "Two-factor login is required for your role and can't be turned off");
  if (!(await bcrypt.compare(parsed.data.password, user.passwordHash))) throw new HttpError(400, "Wrong password");
  if (!(await consumeSecondFactor(user.id, parsed.data.code))) throw new HttpError(400, "Wrong code");
  await prisma.user.update({ where: { id: user.id }, data: { totpEnabled: false, totpSecret: null, totpPendingSecret: null, totpLastStep: null, totpRecoveryHashes: [] } });
  await logActivity(req, "TWO_FACTOR_DISABLED", { userId: user.id });
  res.json({ enabled: false });
});

authRouter.post("/2fa/recovery-codes", authenticate, async (req, res) => {
  const parsed = codeSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  if (!(await consumeSecondFactor(req.user!.userId, parsed.data.code))) throw new HttpError(400, "Wrong code");
  const codes = newRecoveryCodes();
  await prisma.user.update({ where: { id: req.user!.userId }, data: { totpRecoveryHashes: codes.map(hashRecoveryCode) } });
  await logActivity(req, "TWO_FACTOR_RECOVERY_CODES_RENEWED", { userId: req.user!.userId });
  res.json({ recoveryCodes: codes });
});

const policySchema = z.object({ roles: z.array(z.enum(["ADMIN", "MASTER_DISTRIBUTOR", "DISTRIBUTOR", "RETAILER"])) });

// Which roles must use two-factor login. The admin setting it must have it on (no lock-out).
authRouter.put("/2fa/policy", authenticate, async (req, res) => {
  if (req.user!.role !== "ADMIN") throw new HttpError(403, "Forbidden");
  const parsed = policySchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, "roles must be a list of roles");
  const me = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.userId }, select: { totpEnabled: true } });
  if (parsed.data.roles.includes("ADMIN") && !me.totpEnabled) throw new HttpError(400, "Turn on two-factor login for your own account first");
  const value = [...new Set(parsed.data.roles)].join(",");
  await prisma.systemSetting.upsert({ where: { key: "require2faRoles" }, update: { value }, create: { key: "require2faRoles", value } });
  clearPolicyCache();
  await logActivity(req, "TWO_FACTOR_POLICY_UPDATED", { userId: req.user!.userId, details: value || "(none)" });
  res.json({ roles: parsed.data.roles });
});

// Lost phone: the admin turns a user's 2FA off (they set it up again) and ends their sessions.
authRouter.post("/2fa/reset/:userId", authenticate, async (req, res) => {
  if (req.user!.role !== "ADMIN") throw new HttpError(403, "Forbidden");
  const target = await prisma.user.findUnique({ where: { id: String(req.params.userId) }, select: { id: true, phone: true } });
  if (!target) throw new HttpError(404, "User not found");
  if (target.id === req.user!.userId) throw new HttpError(400, "Use your own recovery codes, or ask another admin");
  await prisma.user.update({
    where: { id: target.id },
    data: { totpEnabled: false, totpSecret: null, totpPendingSecret: null, totpLastStep: null, totpRecoveryHashes: [], tokenVersion: { increment: 1 } },
  });
  await logActivity(req, "TWO_FACTOR_RESET", { userId: req.user!.userId, details: `for ${target.phone}` });
  res.json({ ok: true });
});

// Forgot Password — same OTP machinery as login, just a different `purpose` so a
// password-reset OTP can never be replayed to log in (or vice versa) and doesn't
// share the 45s cooldown/attempt-counter with an in-flight login OTP.
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, "New password must be at least 8 characters").max(100),
});

// Change password while logged in. Other devices are logged out; this one gets a new token.
authRouter.post("/password/change", authLimiter, authenticate, async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.userId } });
  if (!(await bcrypt.compare(parsed.data.currentPassword, user.passwordHash))) throw new HttpError(400, "Current password is wrong");
  if (parsed.data.currentPassword === parsed.data.newPassword) throw new HttpError(400, "Choose a different password");
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(parsed.data.newPassword, 10), tokenVersion: { increment: 1 } },
  });
  await logActivity(req, "PASSWORD_CHANGED", { userId: user.id });
  // Every other device is logged out; this one gets a fresh session.
  await revokeAllSessions(user.id, "password changed");
  res.json(await issueSession(req, updated));
});

authRouter.post("/password/reset-request", otpSendIpLimiter, otpSendLimiter, async (req, res) => {
  const parsed = otpRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const { phone } = parsed.data;

  const user = await prisma.user.findUnique({ where: { phone } });
  if (!user) {
    // Don't reveal whether the phone is registered — respond the same either way.
    return res.json({ sent: true, expiresInSeconds: OTP_TTL_MINUTES * 60 });
  }

  const recent = await prisma.otpRequest.findFirst({
    where: {
      phone,
      purpose: "PASSWORD_RESET",
      createdAt: { gte: new Date(Date.now() - OTP_REQUEST_COOLDOWN_SECONDS * 1000) },
    },
    orderBy: { createdAt: "desc" },
  });
  if (recent) {
    throw new HttpError(429, "Please wait before requesting another OTP.");
  }

  const otp = generateOtp();
  const otpHash = await bcrypt.hash(otp, 10);
  const created = await prisma.otpRequest.create({
    data: { phone, otpHash, purpose: "PASSWORD_RESET", expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000) },
  });

  await deliverOtp(phone, "PASSWORD_RESET_OTP", otp, created.id);

  res.json({ sent: true, expiresInSeconds: OTP_TTL_MINUTES * 60 });
});

const passwordResetSchema = z.object({
  phone: z.string().min(10).max(15),
  otp: z.string().length(6),
  newPassword: z.string().min(6),
});

authRouter.post("/password/reset", authLimiter, async (req, res) => {
  const parsed = passwordResetSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const { phone, otp, newPassword } = parsed.data;

  const user = await prisma.user.findUnique({ where: { phone } });
  if (!user) {
    return res.status(401).json({ error: "Invalid phone number or OTP" });
  }

  const otpRequest = await prisma.otpRequest.findFirst({
    where: { phone, purpose: "PASSWORD_RESET", consumed: false, expiresAt: { gte: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (!otpRequest || otpRequest.attempts >= OTP_MAX_ATTEMPTS) {
    return res.status(401).json({ error: "OTP expired or invalid. Please request a new one." });
  }

  const valid = await bcrypt.compare(otp, otpRequest.otpHash);
  if (!valid) {
    await prisma.otpRequest.update({ where: { id: otpRequest.id }, data: { attempts: { increment: 1 } } });
    return res.status(401).json({ error: "Invalid phone number or OTP" });
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await prisma.$transaction([
    prisma.otpRequest.update({ where: { id: otpRequest.id }, data: { consumed: true } }),
    // Bump tokenVersion so every session logged in under the old (possibly
    // compromised) password is instantly invalidated by the reset.
    prisma.user.update({ where: { id: user.id }, data: { passwordHash, tokenVersion: { increment: 1 } } }),
  ]);
  await logActivity(req, "PASSWORD_RESET", { userId: user.id });

  res.json({ ok: true });
});

// "Logout All Devices" — bumping tokenVersion instantly invalidates every JWT issued
// before this call, across every device that was logged in.
authRouter.post("/logout-all", authenticate, async (req, res) => {
  await prisma.user.update({
    where: { id: req.user!.userId },
    data: { tokenVersion: { increment: 1 } },
  });
  await revokeAllSessions(req.user!.userId, "logged out of all devices");
  await logActivity(req, "LOGOUT_ALL_DEVICES", { userId: req.user!.userId });
  res.json({ ok: true });
});

// ---- Sessions: short access token + rotating refresh token (services/sessions.ts) ----

const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });

// New access token (+ a new refresh token, which replaces the old one) without logging in again.
authRouter.post("/refresh", authLimiter, async (req, res) => {
  const parsed = refreshSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, "Send the refreshToken from login");
  res.json(await refreshSession(req, parsed.data.refreshToken));
});

// Log out of this device: the refresh token (and the session's access tokens) stop working.
// Works without a valid access token, so an app can always log out.
authRouter.post("/logout", async (req, res) => {
  const parsed = refreshSchema.safeParse(req.body);
  if (parsed.success) await endSession(parsed.data.refreshToken);
  res.json({ ok: true });
});

authRouter.get("/sessions", authenticate, async (req, res) => {
  res.json({ sessions: await listSessions(req.user!.userId, req.user!.sid) });
});

authRouter.delete("/sessions/:id", authenticate, async (req, res) => {
  await revokeSession(req.user!.userId, String(req.params.id));
  await logActivity(req, "SESSION_REVOKED", { userId: req.user!.userId, details: String(req.params.id).slice(0, 8) });
  res.json({ ok: true });
});

// "Last Login Device History" — every login already writes an ActivityLog row with the
// requesting IP + user-agent (see logActivity calls above); this just surfaces that
// existing trail rather than needing a separate device-tracking table.
authRouter.get("/login-history", authenticate, async (req, res) => {
  const entries = await prisma.activityLog.findMany({
    where: { userId: req.user!.userId, action: "LOGIN_SUCCESS" },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { ipAddress: true, userAgent: true, details: true, createdAt: true },
  });
  res.json({ entries });
});

authRouter.get("/pin/status", authenticate, async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: req.user!.userId },
    select: { transactionPinHash: true, pinEnabled: true },
  });
  res.json({ hasPin: user.transactionPinHash !== null, pinEnabled: user.pinEnabled });
});

const pinValue = z.string().regex(/^\d{4,6}$/, "PIN must be 4-6 digits");
const setPinSchema = z.object({ pin: pinValue, currentPin: z.string().optional() });

// First PIN: just set it. Changing an existing PIN needs the current one (an unlocked
// phone in the wrong hands must not be able to replace the PIN); forgot it → OTP reset.
authRouter.post("/pin/set", authenticate, async (req, res) => {
  const parsed = setPinSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.userId }, select: { transactionPinHash: true } });
  if (user.transactionPinHash) {
    const failure = await checkPin(req.user!.userId, parsed.data.currentPin);
    if (failure) return res.status(failure.status).json(failure.body);
  }
  const transactionPinHash = await bcrypt.hash(parsed.data.pin, 10);
  await prisma.user.update({ where: { id: req.user!.userId }, data: { transactionPinHash, pinFailedAttempts: 0, pinLockedUntil: null } });
  await logActivity(req, user.transactionPinHash ? "PIN_CHANGED" : "PIN_SET", { userId: req.user!.userId });
  res.json({ ok: true });
});

const togglePinSchema = z.object({ enabled: z.boolean(), pin: z.string().optional() });

// Turning the PIN on is always allowed; turning it off needs the PIN.
authRouter.post("/pin/toggle", authenticate, async (req, res) => {
  const parsed = togglePinSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.userId } });
  if (parsed.data.enabled && !user.transactionPinHash) {
    throw new HttpError(400, "Set a PIN before enabling it");
  }
  if (!parsed.data.enabled && user.pinEnabled) {
    const failure = await checkPin(user.id, parsed.data.pin);
    if (failure) return res.status(failure.status).json(failure.body);
  }
  await prisma.user.update({ where: { id: user.id }, data: { pinEnabled: parsed.data.enabled } });
  await logActivity(req, parsed.data.enabled ? "PIN_ENABLED" : "PIN_DISABLED", { userId: user.id });
  res.json({ pinEnabled: parsed.data.enabled });
});

// Forgot PIN: an OTP to the account's own mobile, then a new PIN. Separate OTP purpose,
// so a PIN-reset OTP can't be used to log in and vice versa.
authRouter.post("/pin/reset-request", otpSendIpLimiter, authenticate, otpSendLimiter, async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.userId }, select: { phone: true } });
  const recent = await prisma.otpRequest.findFirst({
    where: { phone: user.phone, purpose: "PIN_RESET", createdAt: { gte: new Date(Date.now() - OTP_REQUEST_COOLDOWN_SECONDS * 1000) } },
  });
  if (recent) throw new HttpError(429, "Please wait before requesting another OTP.");
  const otp = generateOtp();
  const created = await prisma.otpRequest.create({
    data: { phone: user.phone, otpHash: await bcrypt.hash(otp, 10), purpose: "PIN_RESET", expiresAt: new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000) },
  });
  await deliverOtp(user.phone, "PIN_RESET_OTP", otp, created.id);
  res.json({ sent: true, expiresInSeconds: OTP_TTL_MINUTES * 60 });
});

const pinResetSchema = z.object({ otp: z.string().length(6), newPin: pinValue });

authRouter.post("/pin/reset", authLimiter, authenticate, async (req, res) => {
  const parsed = pinResetSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.userId }, select: { id: true, phone: true } });
  const otpRequest = await prisma.otpRequest.findFirst({
    where: { phone: user.phone, purpose: "PIN_RESET", consumed: false, expiresAt: { gte: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (!otpRequest || otpRequest.attempts >= OTP_MAX_ATTEMPTS) {
    throw new HttpError(400, "OTP expired or invalid. Please request a new one.");
  }
  if (!(await bcrypt.compare(parsed.data.otp, otpRequest.otpHash))) {
    await prisma.otpRequest.update({ where: { id: otpRequest.id }, data: { attempts: { increment: 1 } } });
    throw new HttpError(400, "Incorrect OTP");
  }
  await prisma.$transaction([
    prisma.otpRequest.update({ where: { id: otpRequest.id }, data: { consumed: true } }),
    prisma.user.update({
      where: { id: user.id },
      data: { transactionPinHash: await bcrypt.hash(parsed.data.newPin, 10), pinFailedAttempts: 0, pinLockedUntil: null },
    }),
  ]);
  await logActivity(req, "PIN_RESET", { userId: user.id });
  res.json({ ok: true });
});

const profileSchema = z.object({
  email: z.string().trim().email().max(120).nullable(),
});

// Profile edit from the app. Name and mobile are KYC/identity fields changed only by the
// distributor/admin; the user can maintain their email.
authRouter.patch("/me", authenticate, async (req, res) => {
  const parsed = profileSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const email = parsed.data.email?.toLowerCase() || null;
  if (email) {
    const taken = await prisma.user.findFirst({ where: { email, id: { not: req.user!.userId } }, select: { id: true } });
    if (taken) throw new HttpError(409, "This email is already used by another account");
  }
  const user = await prisma.user.update({ where: { id: req.user!.userId }, data: { email } });
  res.json({ ...(await sessionUser(user)), email: user.email });
});

authRouter.get("/me", authenticate, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    include: { wallet: true },
  });
  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }
  res.json({
    ...(await sessionUser(user)),
    email: user.email,
    kycStatus: user.kycStatus,
    walletBalance: user.wallet?.balance,
  });
});
