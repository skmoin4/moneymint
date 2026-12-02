import nodemailer, { type Transporter } from "nodemailer";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { loadIntegration } from "./integrations/config";

/**
 * Email through any SMTP service (Amazon SES, SendGrid, Zoho, Gmail/Workspace…), configured in
 * Admin → Integrations → Email. MOCK = only logged. The SMTP password is the integration's
 * write-only secret. Every attempt is written to EmailLog.
 */
export const emailConfigSchema = z.object({
  host: z.string().max(200).default(""),
  port: z.number().int().min(1).max(65535).default(587),
  secure: z.boolean().default(false), // true for port 465; STARTTLS is used on 587 either way
  username: z.string().max(200).default(""),
  fromAddress: z.string().max(200).default(""),
  fromName: z.string().max(100).default("MoneyMint"),
  copyNotifications: z.boolean().default(false), // also email in-app notifications to users with an email
});

export async function emailSettings() {
  return loadIntegration("EMAIL", emailConfigSchema);
}

let cached: { key: string; transport: Transporter } | null = null;

export async function sendEmail(toEmail: string, subject: string, message: string, html?: string): Promise<boolean> {
  const s = await emailSettings();
  const log = (status: string, provider: string, error?: string) =>
    prisma.emailLog.create({ data: { toEmail, subject, message: message.slice(0, 5000), status, provider, error } }).catch(() => null);
  if (s.mode === "OFF") {
    await log("SKIPPED", "none", "Email is off");
    return false;
  }
  if (s.mode === "MOCK") {
    await log("SENT", "MOCK");
    return true;
  }
  const c = s.config;
  if (!c.host || !c.fromAddress) {
    await log("FAILED", "SMTP", "SMTP host / from address not set");
    return false;
  }
  const key = JSON.stringify([c.host, c.port, c.secure, c.username, s.apiSecret]);
  if (!cached || cached.key !== key) {
    cached = {
      key,
      transport: nodemailer.createTransport({
        host: c.host,
        port: c.port,
        secure: c.secure,
        auth: c.username ? { user: c.username, pass: s.apiSecret } : undefined,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      }),
    };
  }
  try {
    await cached.transport.sendMail({ from: { name: c.fromName, address: c.fromAddress }, to: toEmail, subject, text: message, ...(html ? { html } : {}) });
    await log("SENT", c.host);
    return true;
  } catch (e) {
    await log("FAILED", c.host, (e as Error).message.slice(0, 300));
    return false;
  }
}
