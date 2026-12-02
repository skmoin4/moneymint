import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { Request } from "express";
import { verifyToken } from "../utils/jwt";
import { limiterStore } from "./rateLimitStore";

/** Limits can be tuned per environment (e.g. raised on a test server). */
const envInt = (name: string, def: number) => (/^\d+$/.test(process.env[name] ?? "") ? Number(process.env[name]) : def);

// Rate limiters that run before the `authenticate` middleware can't read req.user yet,
// so they decode the JWT directly here. Keying by user id (not just IP) matters for a
// consumer app: many retailers on the same mobile carrier share one public IP behind
// carrier-grade NAT, and IP-only limiting would let them throttle each other.
function userOrIpKey(req: Request): string {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) {
    try {
      const payload = verifyToken(header.slice(7));
      return `user:${payload.userId}`;
    } catch {
      // fall through to IP-based keying below
    }
  }
  return ipKeyGenerator(req.ip ?? "unknown");
}

// Login / OTP-check / reset attempts. Only FAILED attempts count: thousands of retailers on one
// mobile carrier share a public IP (carrier-grade NAT), so counting successful logins per IP would
// lock honest users out. Guessing one account is also capped per account (routes/auth.ts).
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: envInt("AUTH_RATE_LIMIT", 30),
  skipSuccessfulRequests: true,
  store: limiterStore("auth"),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Please try again in a few minutes." },
});

// Sending an OTP costs an SMS: every send counts, per phone number and per IP.
function otpTargetKey(req: Request): string {
  const phone = typeof req.body?.phone === "string" ? req.body.phone.replace(/\D/g, "").slice(-10) : "";
  if (phone) return `phone:${phone}`;
  return userOrIpKey(req);
}

export const otpSendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: envInt("OTP_SEND_LIMIT", 5),
  store: limiterStore("otp-target"),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: otpTargetKey,
  message: { error: "Too many OTPs requested for this number. Please try again in 15 minutes." },
});

export const otpSendIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: envInt("OTP_SEND_IP_LIMIT", 30),
  store: limiterStore("otp-ip"),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many OTP requests from this network. Please try again in a few minutes." },
});

export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: envInt("API_RATE_LIMIT", 300), // per user per minute; a busy admin panel makes ~10 calls a page
  store: limiterStore("api"),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  message: { error: "Too many requests. Please slow down." },
});

export const transactionLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: envInt("TXN_RATE_LIMIT", 20),
  store: limiterStore("txn"),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
  message: { error: "Too many transaction requests. Please slow down." },
});
