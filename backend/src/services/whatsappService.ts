import { z } from "zod";
import { prisma } from "../config/prisma";
import { callSchema, callVendor, pick } from "./integrations/http";
import { loadIntegration } from "./integrations/config";
import { SMS_PURPOSES, renderMessage, templateVariables, type SmsPurpose } from "./sms";
import { renderTemplate } from "./providerClient";

/**
 * WhatsApp Business messages through a provider described as data (Admin → Integrations →
 * WhatsApp): Meta WhatsApp Cloud API, Gupshup, Interakt, AiSensy… Business-initiated messages
 * must use templates approved by Meta, so each purpose maps to a template name (+ language);
 * the variables are those of the matching SMS purpose, in the same order.
 *
 * Placeholders in the URL/body/headers: {apikey} {mobile} (91XXXXXXXXXX) {mobile10}
 * {message} (the filled-in text) {template} {language} {var1}…{var9}, and two raw JSON
 * placeholders written by us: {params_json} (["v1","v2"]) and {params_meta}
 * ([{"type":"text","text":"v1"},…] — the Cloud API body component format).
 */
export const whatsappConfigSchema = z.object({
  headers: z.string().max(2000).optional().default(""),
  timeoutSeconds: z.number().int().min(3).max(60).default(20),
  // One per line: PURPOSE=template_name:language   e.g. ANNOUNCEMENT=announcement:en
  templates: z.string().max(4000).default(""),
  // Purposes sent automatically next to SMS/push (comma separated). Broadcasts always use ANNOUNCEMENT.
  autoPurposes: z.string().max(500).default(""),
  send: callSchema.extend({ messageIdField: z.string().max(200).optional().default("") }).prefault({}),
});

export async function whatsappSettings() {
  return loadIntegration("WHATSAPP", whatsappConfigSchema);
}

function templateFor(lines: string, purpose: string) {
  for (const line of lines.split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*([^:\s]+)(?::\s*([\w-]+))?\s*$/.exec(line);
    if (m && m[1] === purpose) return { name: m[2], language: m[3] ?? "en" };
  }
  return null;
}

export async function sendWhatsapp(phone: string, purpose: SmsPurpose, vars: Record<string, string | number>): Promise<boolean> {
  const s = await whatsappSettings();
  const content = (await prisma.smsTemplate.findUnique({ where: { purpose } }))?.content ?? SMS_PURPOSES[purpose].content;
  const message = renderMessage(content, vars);
  const tpl = templateFor(s.config.templates, purpose);
  // As with SMS: with a live provider, OTPs are never kept readable in the log.
  const logged = purpose.endsWith("_OTP") && s.mode === "HTTP" && vars.otp !== undefined ? renderMessage(content, { ...vars, otp: "******" }) : message;
  const log = (data: { status: string; provider: string; error?: string; httpStatus?: number; providerMessageId?: string | null }) =>
    prisma.whatsappLog.create({ data: { toPhone: phone, message: logged, purpose, template: tpl?.name ?? null, ...data } }).catch(() => null);

  if (s.mode === "OFF") {
    await log({ status: "SKIPPED", provider: "none", error: "WhatsApp is off" });
    return false;
  }
  if (s.mode === "MOCK") {
    await log({ status: "SENT", provider: "MOCK" });
    return true;
  }
  if (!tpl) {
    await log({ status: "SKIPPED", provider: s.name || "HTTP", error: `No WhatsApp template set for ${purpose}` });
    return false;
  }
  const values = templateVariables(SMS_PURPOSES[purpose].content).map((k) => String(vars[k] ?? ""));
  const digits = phone.replace(/\D/g, "").slice(-10);
  const named: Record<string, string> = { apikey: s.apiKey, apisecret: s.apiSecret, mobile: `91${digits}`, mobile10: digits, message, template: tpl.name, language: tpl.language };
  values.forEach((v, i) => (named[`var${i + 1}`] = v));
  // Raw JSON placeholders are filled first (we build that JSON ourselves, so it is safe).
  const spec = {
    ...s.config.send,
    bodyTemplate: s.config.send.bodyTemplate
      .split("{params_meta}")
      .join(JSON.stringify(values.map((text) => ({ type: "text", text }))))
      .split("{params_json}")
      .join(JSON.stringify(values)),
  };
  const r = await callVendor(spec, named, { headers: s.config.headers, timeoutSeconds: s.config.timeoutSeconds });
  await log({
    status: r.success ? "SENT" : "FAILED",
    provider: s.name || "HTTP",
    httpStatus: r.status,
    providerMessageId: r.success ? pick(r.json, s.config.send.messageIdField) : null,
    error: r.success ? undefined : r.error,
  });
  return r.success;
}

/** Sends the purpose on WhatsApp too when the admin turned it on for automatic messages. */
export async function maybeWhatsapp(phone: string, purpose: SmsPurpose, vars: Record<string, string | number>) {
  const s = await whatsappSettings();
  if (s.mode === "OFF") return;
  const auto = s.config.autoPurposes.split(",").map((p) => p.trim());
  if (auto.includes(purpose)) await sendWhatsapp(phone, purpose, vars).catch(() => null);
}

export { renderTemplate };
