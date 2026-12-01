import crypto from "crypto";
import fs from "fs";
import { prisma } from "../config/prisma";

/**
 * Push notifications through Firebase Cloud Messaging (HTTP v1 API), using a Firebase
 * service-account key — no SDK needed. Configure with FCM_SERVICE_ACCOUNT: the service
 * account JSON itself, base64 of it, or a path to the file. Without it, pushes are skipped
 * (in-app notifications still work). Device tokens come from POST /app/devices.
 */
interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

function loadServiceAccount(): ServiceAccount | null {
  const raw = process.env.FCM_SERVICE_ACCOUNT?.trim();
  if (!raw) return null;
  try {
    const text = raw.startsWith("{") ? raw : fs.existsSync(raw) ? fs.readFileSync(raw, "utf8") : Buffer.from(raw, "base64").toString("utf8");
    const sa = JSON.parse(text) as ServiceAccount;
    if (!sa.project_id || !sa.client_email || !sa.private_key) throw new Error("missing fields");
    return sa;
  } catch (err) {
    console.error("FCM_SERVICE_ACCOUNT is set but could not be read:", (err as Error).message);
    return null;
  }
}

const account = loadServiceAccount();
const FCM_BASE = (process.env.FCM_API_BASE || "https://fcm.googleapis.com").replace(/\/$/, "");
let cachedToken: { value: string; expiresAt: number } | null = null;

export function pushConfigured() {
  return account ? { configured: true, projectId: account.project_id } : { configured: false, projectId: null };
}

const b64url = (v: Buffer | string) => Buffer.from(v).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

/** OAuth2 access token from the service account (JWT bearer grant), cached until near expiry. */
async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  const sa = account!;
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: tokenUri, iat: now, exp: now + 3600 })
  );
  const signature = b64url(crypto.createSign("RSA-SHA256").update(`${header}.${claims}`).sign(sa.private_key));
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claims}.${signature}` }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!res.ok || !json.access_token) throw new Error(`FCM auth failed: ${json.error_description ?? res.status}`);
  cachedToken = { value: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
  return json.access_token;
}

/** Sends to one device. Returns "ok", "invalid" (token is dead — delete it) or an error text. */
async function sendToToken(token: string, title: string, body: string, data: Record<string, string>): Promise<"ok" | "invalid" | string> {
  const res = await fetch(`${FCM_BASE}/v1/projects/${account!.project_id}/messages:send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: { token, notification: { title, body }, data, android: { priority: "high" }, apns: { payload: { aps: { sound: "default" } } } },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.ok) return "ok";
  const err = (await res.json().catch(() => ({}))) as { error?: { status?: string; message?: string; details?: { errorCode?: string }[] } };
  const code = err.error?.details?.find((d) => d.errorCode)?.errorCode ?? err.error?.status ?? "";
  if (res.status === 404 || code === "UNREGISTERED" || (code === "INVALID_ARGUMENT" && /registration token/i.test(err.error?.message ?? ""))) {
    return "invalid";
  }
  return `${res.status} ${code || err.error?.message || ""}`.trim();
}

/**
 * Push to every device of a user. Never throws — notifications must not break the money
 * flow that triggered them. Dead tokens are removed.
 */
export async function pushToUser(userId: string, title: string, body: string, data: Record<string, string> = {}) {
  if (!account) return { status: "NOT_CONFIGURED" as const };
  try {
    const devices = await prisma.deviceToken.findMany({ where: { userId }, select: { token: true } });
    if (devices.length === 0) {
      await prisma.pushLog.create({ data: { userId, title, body, status: "NO_DEVICE" } });
      return { status: "NO_DEVICE" as const };
    }
    let delivered = 0;
    const errors: string[] = [];
    for (const d of devices) {
      const r = await sendToToken(d.token, title, body, data).catch((e) => (e as Error).message);
      if (r === "ok") delivered++;
      else if (r === "invalid") await prisma.deviceToken.deleteMany({ where: { token: d.token } });
      else errors.push(r);
    }
    const status = delivered === devices.length ? "SENT" : delivered > 0 ? "PARTIAL" : "FAILED";
    await prisma.pushLog.create({ data: { userId, title, body, status, devices: devices.length, delivered, error: errors[0] ?? null } });
    return { status, delivered, devices: devices.length };
  } catch (err) {
    console.error("push failed", err);
    await prisma.pushLog.create({ data: { userId, title, body, status: "FAILED", error: (err as Error).message } }).catch(() => null);
    return { status: "FAILED" as const };
  }
}
