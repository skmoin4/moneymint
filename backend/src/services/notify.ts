import { prisma } from "../config/prisma";
import { pushToUser } from "./push";

/**
 * In-app notification (the bell / notifications list) plus a push to the user's phones, and an
 * email copy when Integrations → Email has "copy notifications" on and the user has an email.
 * Fire-and-forget safe: never throws.
 */
export async function notifyUser(userId: string, message: string, opts: { title?: string; data?: Record<string, string> } = {}) {
  await prisma.userNotification.create({ data: { userId, message } }).catch(() => null);
  void pushToUser(userId, opts.title ?? "MoneyMint", message, opts.data);
  void emailCopy(userId, opts.title ?? "MoneyMint", message).catch(() => null);
}

async function emailCopy(userId: string, title: string, message: string) {
  const { emailSettings, sendEmail } = await import("./emailService");
  const s = await emailSettings();
  if (s.mode === "OFF" || !s.config.copyNotifications) return;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (user?.email) await sendEmail(user.email, title === "MoneyMint" ? "MoneyMint notification" : title, message);
}
