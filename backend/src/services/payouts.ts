import crypto from "crypto";
import { z } from "zod";
import { MAX_AMOUNT, moneySetting } from "../utils/money";
import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import { withWriteConflictRetry } from "../utils/dbRetry";
import { callSchema, callVendor, pick } from "./integrations/http";
import { loadIntegration } from "./integrations/config";
import { creditWallet, debitWallet } from "./walletOps";
import { notifyUser } from "./notify";
import type { Payout } from "../generated/prisma/client";

/**
 * Wallet → own bank account withdrawals.
 *
 * Money rules: the payout row is inserted before the wallet is touched (a repeated clientRef
 * fails on the unique key without holding a wallet lock); amount + fee are debited with
 * ledger lines in the same DB transaction (never below zero); every status change is claimed
 * with updateMany on the expected status, so a vendor webhook, a status check and an admin
 * action can never settle or refund twice; a request that may have reached the vendor is
 * never re-sent — unclear answers stay PROCESSING until the vendor confirms.
 *
 * Vendors (RazorpayX Payouts, Cashfree Payouts, Decentro...) are configured as data in
 * Admin → Integrations → Payouts. MOCK rules: account ending 2222 → FAILED; ending 3333 →
 * PENDING, then SUCCESS on the first status check; anything else → SUCCESS.
 */

const statusCall = callSchema.extend({
  statusField: z.string().max(200).optional().default("status"),
  successValues: z.string().max(300).optional().default("SUCCESS,PROCESSED"),
  failureValues: z.string().max(300).optional().default("FAILED,REVERSED,REJECTED"),
  utrField: z.string().max(200).optional().default(""),
  vendorRefField: z.string().max(200).optional().default(""),
});

export const payoutConfigSchema = z.object({
  feeType: z.enum(["FLAT", "PERCENT"]).default("FLAT"),
  feeValue: moneySetting(1000).default(0),
  minAmount: moneySetting(MAX_AMOUNT).default(100),
  maxAmount: moneySetting(MAX_AMOUNT).default(200000),
  dailyLimit: moneySetting(MAX_AMOUNT).default(200000), // per user, all payouts today (IST)
  approval: z.enum(["ALL", "ABOVE", "NONE"]).default("ALL"),
  autoApproveUpTo: moneySetting(MAX_AMOUNT).default(5000), // with approval=ABOVE
  requireVerifiedAccount: z.boolean().default(true),
  requireKyc: z.boolean().default(true),
  callbackToken: z.string().max(100).optional().default(""),
  webhookRefParam: z.string().max(50).optional().default("ref"),
  webhookStatusParam: z.string().max(50).optional().default("status"),
  webhookUtrParam: z.string().max(50).optional().default("utr"),
  headers: z.string().max(2000).optional().default(""),
  timeoutSeconds: z.number().int().min(3).max(60).default(30),
  transfer: statusCall.prefault({}),
  status: statusCall.prefault({}),
});
export type PayoutConfig = z.infer<typeof payoutConfigSchema>;

export async function payoutSettings() {
  return loadIntegration("PAYOUT", payoutConfigSchema);
}

export function payoutFee(cfg: PayoutConfig, amount: number) {
  const fee = cfg.feeType === "PERCENT" ? (amount * cfg.feeValue) / 100 : cfg.feeValue;
  return Math.round(fee * 100) / 100;
}

const NAME_OK = 60;
const startOfIstDay = () => {
  const ist = new Date(Date.now() + 330 * 60_000);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - 330 * 60_000);
};

// ---- Request ---------------------------------------------------------------------------

export async function requestPayout(userId: string, input: { accountId: string; amount: number; mode: "IMPS" | "NEFT"; clientRef?: string }) {
  const s = await payoutSettings();
  if (s.mode === "OFF") throw new HttpError(400, "Withdrawals to bank are not available yet");
  const cfg = s.config;
  if (input.clientRef) {
    const existing = await prisma.payout.findUnique({ where: { userId_clientRef: { userId, clientRef: input.clientRef } } });
    if (existing) return { payout: existing, duplicate: true };
  }
  const amount = Math.round(input.amount * 100) / 100;
  if (amount < cfg.minAmount || amount > cfg.maxAmount) throw new HttpError(400, `Amount must be between ₹${cfg.minAmount} and ₹${cfg.maxAmount}`);

  const [user, account] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { kycStatus: true, role: true } }),
    prisma.payoutAccount.findUnique({ where: { id: input.accountId } }),
  ]);
  if (user.role === "ADMIN") throw new HttpError(400, "Admins don't withdraw through payouts");
  if (cfg.requireKyc && user.kycStatus !== "APPROVED") throw new HttpError(403, "Complete your KYC to withdraw to bank", "KYC_REQUIRED");
  if (!account || account.userId !== userId || !account.isActive) throw new HttpError(404, "Bank account not found");
  if (account.verified === false) throw new HttpError(400, "This bank account failed verification");
  if (cfg.requireVerifiedAccount && account.verified !== true) throw new HttpError(400, "This bank account is not verified yet", "ACCOUNT_NOT_VERIFIED");

  const today = await prisma.payout.aggregate({
    where: { userId, createdAt: { gte: startOfIstDay() }, status: { in: ["REQUESTED", "PROCESSING", "SUCCESS"] } },
    _sum: { amount: true },
  });
  if (Number(today._sum.amount ?? 0) + amount > cfg.dailyLimit) throw new HttpError(400, `Daily withdrawal limit is ₹${cfg.dailyLimit}`);

  const fee = payoutFee(cfg, amount);
  // A holder name that doesn't match the KYC name always goes to the admin.
  const nameMismatch = account.nameScore !== null && account.nameScore < NAME_OK;
  const needsApproval = nameMismatch || cfg.approval === "ALL" || (cfg.approval === "ABOVE" && amount > cfg.autoApproveUpTo);
  const masked = `XXXX${account.accountNumber.slice(-4)}`;

  let payout: Payout;
  try {
    payout = await withWriteConflictRetry(() =>
      prisma.$transaction(async (tx) => {
        const p = await tx.payout.create({
          data: { userId, accountId: account.id, amount, fee, mode: input.mode, needsApproval, clientRef: input.clientRef ?? null, remarks: nameMismatch ? "Account holder name differs from KYC name" : null },
        });
        await debitWallet(tx, userId, amount, "PAYOUT", `Withdrawal to bank ${masked} (${input.mode})`, p.id);
        if (fee > 0) await debitWallet(tx, userId, fee, "PAYOUT_FEE", `Withdrawal fee ${masked}`, p.id);
        return p;
      })
    );
  } catch (err) {
    if (input.clientRef && (err as { code?: string }).code === "P2002") {
      const existing = await prisma.payout.findUnique({ where: { userId_clientRef: { userId, clientRef: input.clientRef } } });
      if (existing) return { payout: existing, duplicate: true };
    }
    if (err instanceof HttpError && err.message === "Insufficient balance") throw new HttpError(400, fee > 0 ? `Insufficient balance (₹${amount} + ₹${fee} fee)` : "Insufficient balance");
    throw err;
  }
  if (!needsApproval) payout = await sendPayout(payout.id, null);
  return { payout, duplicate: false };
}

// ---- Vendor ------------------------------------------------------------------------------

type Outcome = { status: "SUCCESS" | "FAILED" | "PENDING"; utr: string | null; vendorRef: string | null; message: string | null };

function readOutcome(json: unknown, spec: z.infer<typeof statusCall>, httpOk: boolean): Outcome {
  const raw = (pick(json, spec.statusField) ?? "").toUpperCase();
  const list = (v: string) => v.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
  const status = httpOk && list(spec.successValues).includes(raw) ? "SUCCESS" : httpOk && list(spec.failureValues).includes(raw) ? "FAILED" : "PENDING";
  return { status, utr: pick(json, spec.utrField), vendorRef: pick(json, spec.vendorRefField), message: pick(json, spec.errorField) };
}

async function vendorTransfer(p: Payout): Promise<Outcome | "NOT_DELIVERED"> {
  const s = await payoutSettings();
  const acc = await prisma.payoutAccount.findUniqueOrThrow({ where: { id: p.accountId } });
  if (s.mode === "MOCK") {
    if (process.env.NODE_ENV === "production") return "NOT_DELIVERED";
    if (acc.accountNumber.endsWith("2222")) return { status: "FAILED", utr: null, vendorRef: `mock-${p.id.slice(0, 8)}`, message: "Beneficiary bank is down" };
    if (acc.accountNumber.endsWith("3333")) return { status: "PENDING", utr: null, vendorRef: `mock-${p.id.slice(0, 8)}`, message: null };
    return { status: "SUCCESS", utr: `MOCKUTR${Date.now()}`, vendorRef: `mock-${p.id.slice(0, 8)}`, message: null };
  }
  const r = await callVendor(
    s.config.transfer,
    { apikey: s.apiKey, apisecret: s.apiSecret, ref: p.id, account: acc.accountNumber, ifsc: acc.ifsc, name: acc.verifiedName ?? acc.holderName, amount: String(Number(p.amount)), amountpaise: String(Math.round(Number(p.amount) * 100)), mode: p.mode },
    { headers: s.config.headers, timeoutSeconds: s.config.timeoutSeconds }
  );
  if (!r.delivered) return "NOT_DELIVERED";
  if (r.json === undefined) return { status: "PENDING", utr: null, vendorRef: null, message: r.error ?? null };
  return readOutcome(r.json, s.config.transfer, r.answered);
}

async function vendorStatus(p: Payout): Promise<Outcome | null> {
  const s = await payoutSettings();
  if (s.mode === "MOCK") {
    const acc = await prisma.payoutAccount.findUniqueOrThrow({ where: { id: p.accountId } });
    if (acc.accountNumber.endsWith("3333")) return { status: "SUCCESS", utr: `MOCKUTR${Date.now()}`, vendorRef: p.vendorRef, message: null };
    return null;
  }
  if (!s.config.status.url) return null;
  const r = await callVendor(s.config.status, { apikey: s.apiKey, apisecret: s.apiSecret, ref: p.id, vendorref: p.vendorRef ?? "" }, { headers: s.config.headers, timeoutSeconds: s.config.timeoutSeconds });
  if (!r.answered || r.json === undefined) return null;
  return readOutcome(r.json, s.config.status, true);
}

/** Send an approved (or auto-approved) payout to the vendor. Claims REQUESTED → PROCESSING. */
export async function sendPayout(id: string, approvedById: string | null) {
  const claimed = await prisma.payout.updateMany({ where: { id, status: "REQUESTED" }, data: { status: "PROCESSING", approvedById, failureReason: null } });
  if (claimed.count === 0) throw new HttpError(409, "This payout is no longer waiting");
  const p = await prisma.payout.findUniqueOrThrow({ where: { id } });
  let out: Outcome | "NOT_DELIVERED";
  try {
    out = await vendorTransfer(p);
  } catch {
    out = { status: "PENDING", utr: null, vendorRef: null, message: "Unexpected error while sending — will be checked" };
  }
  if (out === "NOT_DELIVERED") {
    // Provably not sent: back to the queue, nothing lost.
    await prisma.payout.updateMany({ where: { id, status: "PROCESSING" }, data: { status: "REQUESTED", failureReason: "Payout vendor not reachable — try again", approvedById: null } });
    return prisma.payout.findUniqueOrThrow({ where: { id } });
  }
  return applyOutcome(id, out);
}

/** Record a vendor answer from any path (reply, webhook, status check, admin). Settles once. */
export async function applyOutcome(id: string, out: Outcome) {
  if (out.status === "PENDING") {
    await prisma.payout.updateMany({ where: { id, status: "PROCESSING" }, data: { vendorRef: out.vendorRef ?? undefined } });
    return prisma.payout.findUniqueOrThrow({ where: { id } });
  }
  const settled = await prisma.$transaction(async (tx) => {
    const c = await tx.payout.updateMany({
      where: { id, status: "PROCESSING" },
      data: { status: out.status, utr: out.utr, vendorRef: out.vendorRef ?? undefined, failureReason: out.status === "FAILED" ? out.message ?? "Failed at the bank" : null, settledAt: new Date() },
    });
    if (c.count === 0) return null;
    const p = await tx.payout.findUniqueOrThrow({ where: { id } });
    if (out.status === "FAILED") await refundPayout(tx, p, "Withdrawal failed");
    return p;
  });
  if (settled) {
    await notifyUser(
      settled.userId,
      settled.status === "SUCCESS" ? `₹${Number(settled.amount)} sent to your bank account${settled.utr ? ` (UTR ${settled.utr})` : ""}.` : `Withdrawal of ₹${Number(settled.amount)} failed: ${settled.failureReason}. The amount is back in your wallet.`,
      { title: settled.status === "SUCCESS" ? "Withdrawal successful" : "Withdrawal failed", data: { type: "PAYOUT", payoutId: settled.id, status: settled.status } }
    );
  }
  return prisma.payout.findUniqueOrThrow({ where: { id } });
}

async function refundPayout(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], p: Payout, why: string) {
  await creditWallet(tx, p.userId, Number(p.amount), "REFUND", `${why}: refund of withdrawal`, p.id);
  if (Number(p.fee) > 0) await creditWallet(tx, p.userId, Number(p.fee), "REFUND", `${why}: refund of withdrawal fee`, p.id);
}

export async function rejectPayout(id: string, adminId: string, reason: string) {
  const p = await prisma.$transaction(async (tx) => {
    const c = await tx.payout.updateMany({ where: { id, status: "REQUESTED" }, data: { status: "REJECTED", failureReason: reason, approvedById: adminId, settledAt: new Date() } });
    if (c.count === 0) throw new HttpError(409, "This payout is no longer waiting");
    const row = await tx.payout.findUniqueOrThrow({ where: { id } });
    await refundPayout(tx, row, "Withdrawal rejected");
    return row;
  });
  await notifyUser(p.userId, `Withdrawal of ₹${Number(p.amount)} was rejected: ${reason}. The amount is back in your wallet.`, { title: "Withdrawal rejected", data: { type: "PAYOUT", payoutId: p.id, status: "REJECTED" } });
  return p;
}

export async function checkPayout(id: string) {
  const p = await prisma.payout.findUniqueOrThrow({ where: { id } });
  if (p.status !== "PROCESSING") return p;
  await prisma.payout.update({ where: { id }, data: { statusChecks: { increment: 1 }, lastCheckAt: new Date() } });
  const out = await vendorStatus(p).catch(() => null);
  return out ? applyOutcome(id, out) : prisma.payout.findUniqueOrThrow({ where: { id } });
}

/** Background: ask the vendor about payouts still PROCESSING (no webhook yet). */
export async function payoutStatusTick() {
  const due = await prisma.payout.findMany({
    where: { status: "PROCESSING", updatedAt: { lt: new Date(Date.now() - 2 * 60_000) }, statusChecks: { lt: 60 } },
    take: 50,
    select: { id: true },
  });
  for (const p of due) await checkPayout(p.id).catch((e) => console.error("payout status check failed", p.id, e));
}

export function newCallbackToken() {
  return crypto.randomBytes(20).toString("hex");
}
