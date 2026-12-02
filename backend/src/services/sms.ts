import { z } from "zod";
import { prisma } from "../config/prisma";
import { readPath, renderTemplate } from "./providerClient";

/**
 * Every SMS the system sends goes through `sendSms(phone, purpose, vars)`. The wording comes
 * from the editable `SmsTemplate` for that purpose (so it can match the DLT-registered text
 * exactly) and the gateway from the active `SmsGateway` (MOCK = log only, HTTP = a real
 * provider described by configuration). Every attempt is written to `SmsLog`.
 */

export const SMS_PURPOSES = {
  LOGIN_OTP: {
    label: "Login OTP",
    content: "Your MoneyMint login OTP is {otp}. Valid for {minutes} minutes. Do not share this with anyone.",
    sample: { otp: "482913", minutes: "5" },
  },
  PASSWORD_RESET_OTP: {
    label: "Password reset OTP",
    content: "Your MoneyMint password reset OTP is {otp}. Valid for {minutes} minutes. Do not share this with anyone.",
    sample: { otp: "482913", minutes: "5" },
  },
  PIN_RESET_OTP: {
    label: "PIN reset OTP",
    content: "Your MoneyMint PIN reset OTP is {otp}. Valid for {minutes} minutes. Do not share this with anyone.",
    sample: { otp: "482913", minutes: "5" },
  },
  TRANSACTION_SUCCESS: {
    label: "Transaction successful",
    content: "{service} of Rs.{amount} for {number} was successful. Ref: {ref}",
    sample: { service: "Recharge", amount: "199", number: "9876543210", ref: "OP123456" },
  },
  TRANSACTION_FAILED: {
    label: "Transaction failed (refunded)",
    content: "{service} of Rs.{amount} for {number} failed. The amount is refunded to your wallet.",
    sample: { service: "Recharge", amount: "199", number: "9876543210" },
  },
  WALLET_TOPUP: {
    label: "Wallet top-up",
    content: "Rs.{amount} added to your MoneyMint wallet via {via}.",
    sample: { amount: "500", via: "UPI QR" },
  },
  BALANCE_REQUEST_APPROVED: {
    label: "Balance request approved",
    content: "Your balance request of Rs.{amount} (UTR: {utr}) has been approved.",
    sample: { amount: "1000", utr: "UTR123456" },
  },
  ANNOUNCEMENT: {
    label: "Broadcast / announcement",
    content: "{message}",
    sample: { message: "Services will be down tonight 1-2 am for maintenance." },
  },
} as const;

export type SmsPurpose = keyof typeof SMS_PURPOSES;

/** Placeholder names in a template, in order of appearance (used for {var1}… / {vars}). */
export function templateVariables(content: string) {
  const out: string[] = [];
  for (const m of content.matchAll(/\{([a-z][a-z0-9_]*)\}/gi)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

let templatesEnsured = false;

/** Creates any missing template rows with the default wording (never overwrites edits). */
export async function ensureSmsTemplates() {
  if (templatesEnsured) return;
  const existing = await prisma.smsTemplate.findMany({ select: { purpose: true } });
  const have = new Set(existing.map((t) => t.purpose));
  const missing = Object.entries(SMS_PURPOSES).filter(([p]) => !have.has(p));
  if (missing.length) {
    await prisma.smsTemplate.createMany({ data: missing.map(([purpose, d]) => ({ purpose, content: d.content })), skipDuplicates: true });
  }
  templatesEnsured = true;
}

// ---- Gateway configuration --------------------------------------------------------

/**
 * A real provider, as data. Placeholders: {apikey} {senderid} {entityid} {templateid} (DLT
 * template id) {vendortemplateid} {mobile} {message} (the filled-in text) {vars} (variable
 * values joined by varsSeparator) {var1}…{var9} (each value, in template order).
 */
export const smsHttpConfigSchema = z.object({
  method: z.enum(["GET", "POST"]).default("POST"),
  url: z.string().max(2000).default(""),
  contentType: z.enum(["FORM", "JSON"]).default("JSON"),
  bodyTemplate: z.string().max(4000).optional().default(""),
  headers: z.string().max(2000).optional().default(""),
  timeoutSeconds: z.number().int().min(3).max(60).default(15),
  mobileFormat: z.enum(["10", "91"]).default("91"), // 9876543210 or 919876543210
  varsSeparator: z.string().max(5).default("|"),
  // Success: HTTP 2xx and, if set, successField's value is one of successValues.
  successField: z.string().max(200).optional().default(""),
  successValues: z.string().max(300).optional().default(""),
  messageIdField: z.string().max(200).optional().default(""),
  errorField: z.string().max(200).optional().default(""),
});
export type SmsHttpConfig = z.infer<typeof smsHttpConfigSchema>;

export async function activeGateway() {
  return prisma.smsGateway.findFirst({ where: { isActive: true }, orderBy: { updatedAt: "desc" } });
}

function clean(v: string) {
  return v.replace(/[\r\n]+/g, " ").trim();
}

export function renderMessage(content: string, vars: Record<string, string | number>) {
  return clean(content.replace(/\{([a-z][a-z0-9_]*)\}/gi, (whole, k: string) => (vars[k] === undefined ? whole : clean(String(vars[k])))));
}

interface RenderedRequest {
  method: "GET" | "POST";
  url: string;
  body?: string;
  headers: Record<string, string>;
}

export function renderSmsRequest(
  cfg: SmsHttpConfig,
  gw: { apiKey: string; senderId: string; entityId: string },
  t: { dltTemplateId: string | null; vendorTemplateId: string | null; content: string },
  phone: string,
  vars: Record<string, string | number>
): RenderedRequest {
  const message = renderMessage(t.content, vars);
  const ordered = templateVariables(t.content).map((k) => clean(String(vars[k] ?? "")));
  const digits = phone.replace(/\D/g, "").slice(-10);
  const values: Record<string, string> = {
    apikey: gw.apiKey,
    senderid: gw.senderId,
    entityid: gw.entityId,
    templateid: t.dltTemplateId ?? "",
    vendortemplateid: t.vendorTemplateId ?? "",
    mobile: cfg.mobileFormat === "91" ? `91${digits}` : digits,
    message,
    vars: ordered.join(cfg.varsSeparator),
  };
  ordered.forEach((v, i) => (values[`var${i + 1}`] = v));

  const headers: Record<string, string> = {};
  for (const line of cfg.headers.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) headers[line.slice(0, i).trim()] = renderTemplate(line.slice(i + 1).trim(), values, "raw");
  }
  const out: RenderedRequest = { method: cfg.method, url: renderTemplate(cfg.url.trim(), values, "url"), headers };
  if (cfg.method === "POST") {
    out.body = renderTemplate(cfg.bodyTemplate, values, cfg.contentType === "JSON" ? "json" : "form");
    headers["Content-Type"] ??= cfg.contentType === "JSON" ? "application/json" : "application/x-www-form-urlencoded";
  }
  return out;
}

function list(csv: string) {
  return csv.split(",").map((v) => v.trim().toUpperCase()).filter(Boolean);
}

// ---- Sending ----------------------------------------------------------------------

export interface SmsResult {
  ok: boolean;
  error?: string;
  logId: string;
}

export async function sendSms(phone: string, purpose: SmsPurpose, vars: Record<string, string | number>): Promise<SmsResult> {
  const result = await sendSmsOnly(phone, purpose, vars);
  // The same message on WhatsApp too, for the purposes the admin picked (Integrations → WhatsApp).
  void import("./whatsappService").then((w) => w.maybeWhatsapp(phone, purpose, vars)).catch(() => null);
  return result;
}

async function sendSmsOnly(phone: string, purpose: SmsPurpose, vars: Record<string, string | number>): Promise<SmsResult> {
  await ensureSmsTemplates();
  const [template, gw] = await Promise.all([prisma.smsTemplate.findUnique({ where: { purpose } }), activeGateway()]);
  const content = template?.content ?? SMS_PURPOSES[purpose].content;
  const message = renderMessage(content, vars);
  // With a real gateway, never keep OTPs readable in the log (admins can see logs). The mock
  // keeps them so development and test servers can read OTPs from SmsLog.
  const logged = purpose.endsWith("_OTP") && gw?.mode === "HTTP" && vars.otp !== undefined ? renderMessage(content, { ...vars, otp: "******" }) : message;
  const log = (data: { status: string; provider: string; error?: string; httpStatus?: number; providerMessageId?: string | null }) =>
    prisma.smsLog.create({ data: { toPhone: phone, message: logged, purpose, dltTemplateId: template?.dltTemplateId ?? null, ...data } });

  if (template && !template.isActive) {
    const row = await log({ status: "SKIPPED", provider: gw?.name ?? "none", error: "Template disabled" });
    return { ok: false, error: "This SMS type is turned off", logId: row.id };
  }
  if (!gw || gw.mode !== "HTTP") {
    const row = await log({ status: "SENT", provider: "MOCK" });
    return { ok: true, logId: row.id };
  }

  const cfg = smsHttpConfigSchema.parse(gw.httpConfig ?? {});
  if (!cfg.url.trim()) {
    const row = await log({ status: "FAILED", provider: gw.name, error: "Gateway URL not configured" });
    return { ok: false, error: "SMS gateway is not configured", logId: row.id };
  }
  const req = renderSmsRequest(cfg, gw, { dltTemplateId: template?.dltTemplateId ?? null, vendorTemplateId: template?.vendorTemplateId ?? null, content }, phone, vars);

  try {
    const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal: AbortSignal.timeout(cfg.timeoutSeconds * 1000) });
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    const field = cfg.successField && json !== undefined ? readPath(json, cfg.successField) : undefined;
    const ok = res.ok && (!cfg.successField || (field !== undefined && list(cfg.successValues).includes(String(field).toUpperCase())));
    const msgId = cfg.messageIdField && json !== undefined ? readPath(json, cfg.messageIdField) : undefined;
    const err = ok ? undefined : String((cfg.errorField && json !== undefined ? readPath(json, cfg.errorField) : undefined) ?? text.slice(0, 300) ?? `HTTP ${res.status}`);
    const row = await log({
      status: ok ? "SENT" : "FAILED",
      provider: gw.name,
      httpStatus: res.status,
      providerMessageId: msgId === undefined || msgId === null ? null : String(msgId),
      error: err,
    });
    return { ok, error: ok ? undefined : err, logId: row.id };
  } catch (e) {
    const err = (e as Error).name === "TimeoutError" ? `No reply within ${cfg.timeoutSeconds}s` : `Could not reach the SMS gateway (${(e as Error).message})`;
    const row = await log({ status: "FAILED", provider: gw.name, error: err });
    return { ok: false, error: err, logId: row.id };
  }
}
