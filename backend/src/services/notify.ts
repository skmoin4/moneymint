import { prisma } from "../config/prisma";
import { pushToUser } from "./push";

/**
 * In-app notification (the bell / notifications list) plus a push to the user's phones.
 * Fire-and-forget safe: never throws.
 */
export async function notifyUser(userId: string, message: string, opts: { title?: string; data?: Record<string, string> } = {}) {
  await prisma.userNotification.create({ data: { userId, message } }).catch(() => null);
  void pushToUser(userId, opts.title ?? "MoneyMint", message, opts.data);
}
