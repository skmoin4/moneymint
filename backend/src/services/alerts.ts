import os from "os";
import { prisma } from "../config/prisma";

/**
 * Sends operational alerts to the owner's phone/chat. Channels (set any or both):
 *   ALERT_TELEGRAM_BOT_TOKEN + ALERT_TELEGRAM_CHAT_ID — a Telegram bot message
 *   ALERT_WEBHOOK_URL — POST {text, content} (Slack, Discord, Google Chat and most tools accept it)
 * Every alert is also stored in AlertEvent (shown on the System Health page).
 */
export function alertChannels() {
  return {
    telegram: Boolean(process.env.ALERT_TELEGRAM_BOT_TOKEN && process.env.ALERT_TELEGRAM_CHAT_ID),
    webhook: Boolean(process.env.ALERT_WEBHOOK_URL),
  };
}

const ICON: Record<string, string> = { critical: "🔴", warning: "🟠", resolved: "✅", test: "🔔" };

async function deliver(text: string): Promise<boolean> {
  const jobs: Promise<Response>[] = [];
  const signal = AbortSignal.timeout(10_000);
  if (process.env.ALERT_TELEGRAM_BOT_TOKEN && process.env.ALERT_TELEGRAM_CHAT_ID) {
    const base = process.env.ALERT_TELEGRAM_API || "https://api.telegram.org";
    jobs.push(
      fetch(`${base}/bot${process.env.ALERT_TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: process.env.ALERT_TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
        signal,
      })
    );
  }
  if (process.env.ALERT_WEBHOOK_URL) {
    jobs.push(fetch(process.env.ALERT_WEBHOOK_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, content: text }), signal }));
  }
  if (!jobs.length) return false;
  const results = await Promise.allSettled(jobs);
  return results.some((r) => r.status === "fulfilled" && r.value.ok);
}

export async function sendAlert(key: string, level: "critical" | "warning" | "resolved" | "test", message: string) {
  const env = process.env.NODE_ENV ?? "development";
  const text = `${ICON[level] ?? ""} MoneyMint ${env === "production" ? "" : `[${env}] `}${level.toUpperCase()}: ${message}\n(${os.hostname()})`;
  const delivered = await deliver(text).catch(() => false);
  await prisma.alertEvent.create({ data: { key, level, message, delivered } }).catch(() => null);
  if (!delivered && alertChannels().telegram === false && alertChannels().webhook === false) console.warn(`[alert] ${text}`);
  return delivered;
}

const repeatMs = () => Number(process.env.ALERT_REPEAT_MINUTES || 60) * 60_000;

/**
 * Records the current state of a check. Sends when it becomes a problem, repeats while it
 * lasts (every ALERT_REPEAT_MINUTES), and sends "resolved" when it clears.
 */
export async function setAlert(key: string, problem: { level: "critical" | "warning"; message: string } | null) {
  const prev = await prisma.alertState.findUnique({ where: { key } });
  const now = new Date();
  if (problem) {
    const due = !prev?.active || !prev.lastSentAt || now.getTime() - prev.lastSentAt.getTime() >= repeatMs() || prev.level !== problem.level;
    await prisma.alertState.upsert({
      where: { key },
      update: { active: true, level: problem.level, message: problem.message, ...(prev?.active ? {} : { changedAt: now }), ...(due ? { lastSentAt: now } : {}) },
      create: { key, active: true, level: problem.level, message: problem.message, lastSentAt: now, changedAt: now },
    });
    if (due) await sendAlert(key, problem.level, problem.message);
  } else if (prev?.active) {
    await prisma.alertState.update({ where: { key }, data: { active: false, changedAt: now } });
    await sendAlert(key, "resolved", `${prev.message} — back to normal`);
  }
}
