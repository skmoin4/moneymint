import crypto from "crypto";
import { z } from "zod";
import { prisma } from "../../config/prisma";
import { readPath, renderTemplate } from "../providerClient";

/**
 * eKYC vendor interface: PAN verification and Aadhaar OTP eKYC (send OTP → verify OTP).
 *
 * Modes: OFF (manual review only — the default), MOCK (test rules below), HTTP (a real vendor
 * such as Surepass, Signzy, Karza or Cashfree Verification, described by configuration — the
 * same idea as the SMS gateway and the recharge "API Parsing Setting").
 *
 * MOCK rules: PAN ending in X → not found; PAN starting with ZZ → valid, name "SOMEONE ELSE";
 * any other PAN → valid with the submitted name. Aadhaar ending in 0000 → "not linked to a
 * mobile"; OTP 123456 verifies (name = the account's name), anything else is wrong.
 */

const call = z.object({
  method: z.enum(["GET", "POST"]).default("POST"),
  url: z.string().max(2000).default(""),
  contentType: z.enum(["JSON", "FORM"]).default("JSON"),
  bodyTemplate: z.string().max(4000).optional().default(""),
  // The call succeeded when HTTP is 2xx and successField (if set) holds one of successValues.
  successField: z.string().max(200).optional().default(""),
  successValues: z.string().max(300).optional().default(""),
  errorField: z.string().max(200).optional().default(""),
});

export const ekycHttpConfigSchema = z.object({
  headers: z.string().max(2000).optional().default(""), // one "Name: value" per line, for every call
  timeoutSeconds: z.number().int().min(3).max(60).default(20),
  pan: call.extend({ nameField: z.string().max(200).optional().default("") }).prefault({}),
  aadhaarOtp: call.extend({ refIdField: z.string().max(200).optional().default("") }).prefault({}),
  aadhaarVerify: call
    .extend({
      nameField: z.string().max(200).optional().default(""),
      dobField: z.string().max(200).optional().default(""),
      genderField: z.string().max(200).optional().default(""),
      addressField: z.string().max(200).optional().default(""),
    })
    .prefault({}),
});
export type EkycHttpConfig = z.infer<typeof ekycHttpConfigSchema>;

export async function ekycConfig() {
  return prisma.ekycConfig.findFirst({ orderBy: { updatedAt: "desc" } });
}

export type EkycMode = "OFF" | "MOCK" | "HTTP";

export async function ekycMode(): Promise<EkycMode> {
  return ((await ekycConfig())?.mode as EkycMode | undefined) ?? "OFF";
}

/** `checked=false` means the vendor could not answer (down, misconfigured) — not "invalid". */
export interface PanCheck {
  checked: boolean;
  valid: boolean;
  nameOnPan: string | null;
  error?: string;
}

export interface OtpStart {
  ok: boolean;
  refId?: string;
  error?: string;
}

export interface AadhaarData {
  name: string | null;
  dob: string | null;
  gender: string | null;
  address: string | null;
}

export interface OtpVerify {
  checked: boolean;
  verified: boolean;
  data?: AadhaarData;
  error?: string;
}

type Call = z.infer<typeof call>;

async function httpCall(cfg: EkycHttpConfig, c: Call, vars: Record<string, string>) {
  if (!c.url.trim()) return { ok: false as const, error: "Vendor URL not configured" };
  const headers: Record<string, string> = {};
  for (const line of cfg.headers.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim()] = renderTemplate(line.slice(i + 1).trim(), vars, "raw");
  }
  let body: string | undefined;
  if (c.method === "POST") {
    body = renderTemplate(c.bodyTemplate, vars, c.contentType === "JSON" ? "json" : "form");
    headers["Content-Type"] ??= c.contentType === "JSON" ? "application/json" : "application/x-www-form-urlencoded";
  }
  try {
    const res = await fetch(renderTemplate(c.url.trim(), vars, "url"), {
      method: c.method,
      headers,
      body,
      signal: AbortSignal.timeout(cfg.timeoutSeconds * 1000),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    const field = c.successField && json !== undefined ? readPath(json, c.successField) : undefined;
    const values = c.successValues.split(",").map((v) => v.trim().toUpperCase()).filter(Boolean);
    const success = res.ok && (!c.successField || (field !== undefined && values.includes(String(field).toUpperCase())));
    const err = c.errorField && json !== undefined ? readPath(json, c.errorField) : undefined;
    return {
      ok: true as const,
      httpOk: res.ok,
      status: res.status,
      success,
      json,
      error: success ? undefined : String(err ?? (text.slice(0, 200) || `HTTP ${res.status}`)),
    };
  } catch (e) {
    return { ok: false as const, error: (e as Error).name === "TimeoutError" ? `No reply within ${cfg.timeoutSeconds}s` : `Could not reach the vendor (${(e as Error).message})` };
  }
}

const str = (v: unknown) => (v === undefined || v === null || v === "" ? null : typeof v === "object" ? JSON.stringify(v) : String(v));

function baseVars(c: { apiKey: string; apiSecret: string }) {
  return { apikey: c.apiKey, apisecret: c.apiSecret, clientref: crypto.randomUUID() };
}

export async function verifyPan(pan: string, name: string, dob?: string): Promise<PanCheck> {
  const c = await ekycConfig();
  const mode = (c?.mode ?? "OFF") as EkycMode;
  if (mode === "OFF") return { checked: false, valid: false, nameOnPan: null, error: "eKYC is off" };
  if (mode === "MOCK") {
    if (pan.endsWith("X")) return { checked: true, valid: false, nameOnPan: null, error: "PAN not found" };
    return { checked: true, valid: true, nameOnPan: pan.startsWith("ZZ") ? "SOMEONE ELSE" : name.toUpperCase() };
  }
  const cfg = ekycHttpConfigSchema.parse(c!.httpConfig ?? {});
  const r = await httpCall(cfg, cfg.pan, { ...baseVars(c!), pan, name, dob: dob ?? "" });
  if (!r.ok) return { checked: false, valid: false, nameOnPan: null, error: r.error };
  // A 2xx reply that says "invalid" is an answer; a non-2xx reply is a vendor problem.
  if (!r.httpOk) return { checked: false, valid: false, nameOnPan: null, error: r.error };
  return {
    checked: true,
    valid: r.success,
    nameOnPan: r.success && cfg.pan.nameField ? str(readPath(r.json, cfg.pan.nameField)) : null,
    error: r.error,
  };
}

export async function startAadhaarOtp(aadhaar: string): Promise<OtpStart> {
  const c = await ekycConfig();
  const mode = (c?.mode ?? "OFF") as EkycMode;
  if (mode === "OFF") return { ok: false, error: "Aadhaar eKYC is not available" };
  if (mode === "MOCK") {
    if (aadhaar.endsWith("0000")) return { ok: false, error: "This Aadhaar is not linked to a mobile number" };
    return { ok: true, refId: `mock-${crypto.randomBytes(6).toString("hex")}` };
  }
  const cfg = ekycHttpConfigSchema.parse(c!.httpConfig ?? {});
  const r = await httpCall(cfg, cfg.aadhaarOtp, { ...baseVars(c!), aadhaar });
  if (!r.ok || !r.success) return { ok: false, error: r.error };
  const refId = str(readPath(r.json, cfg.aadhaarOtp.refIdField));
  if (!refId) return { ok: false, error: "The vendor did not return a reference id" };
  return { ok: true, refId };
}

export async function verifyAadhaarOtp(refId: string, otp: string, accountName: string): Promise<OtpVerify> {
  const c = await ekycConfig();
  const mode = (c?.mode ?? "OFF") as EkycMode;
  if (mode === "OFF") return { checked: false, verified: false, error: "Aadhaar eKYC is not available" };
  if (mode === "MOCK") {
    if (otp !== "123456") return { checked: true, verified: false, error: "Wrong OTP" };
    return { checked: true, verified: true, data: { name: accountName.toUpperCase(), dob: "1990-01-01", gender: "M", address: "Test address, Mumbai 400001" } };
  }
  const cfg = ekycHttpConfigSchema.parse(c!.httpConfig ?? {});
  const v = cfg.aadhaarVerify;
  const r = await httpCall(cfg, v, { ...baseVars(c!), refid: refId, otp });
  if (!r.ok) return { checked: false, verified: false, error: r.error };
  if (!r.success) return { checked: r.httpOk, verified: false, error: r.error };
  return {
    checked: true,
    verified: true,
    data: {
      name: str(readPath(r.json, v.nameField)),
      dob: str(readPath(r.json, v.dobField)),
      gender: str(readPath(r.json, v.genderField)),
      address: str(readPath(r.json, v.addressField)),
    },
  };
}
