import { Router } from "express";
import crypto from "crypto";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { authenticate, authorize } from "../middleware/auth";
import { HttpError } from "../utils/httpError";
import { logActivity } from "../utils/activityLog";
import { requirePinIfEnabled } from "../middleware/requirePin";
import { transactionLimiter } from "../middleware/rateLimiters";
import { clientRefField } from "../utils/idempotency";
import { getDescendantUserIds } from "../utils/hierarchy";
import { IFSC_RE, bankVerifySettings, verifyBankAccount } from "../services/bankVerify";
import { chargeFee } from "../services/walletOps";
import { nameMatchScore } from "../services/kyc/identity";
import { applyOutcome, checkPayout, payoutFee, payoutSettings, rejectPayout, requestPayout, sendPayout } from "../services/payouts";
import type { Payout, PayoutAccount } from "../generated/prisma/client";
import { moneyAmount } from "../utils/money";

const accountView = (a: PayoutAccount) => ({
  id: a.id,
  accountNumber: a.accountNumber,
  ifsc: a.ifsc,
  holderName: a.holderName,
  bankName: a.bankName,
  verified: a.verified,
  verifiedName: a.verifiedName,
  nameMatchesKyc: a.nameScore === null ? null : a.nameScore >= 60,
  createdAt: a.createdAt,
});
const payoutView = (p: Payout) => ({ ...p, amount: Number(p.amount), fee: Number(p.fee) });

// ---- Vendor webhook (no login: the secret token in the URL authenticates it) -------------
export const payoutWebhookRouter = Router();

payoutWebhookRouter.all("/:token", async (req, res) => {
  const s = await payoutSettings();
  const token = String(req.params.token);
  const expected = s.config.callbackToken;
  if (!expected || token.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) {
    return res.status(403).type("text/plain").send("FORBIDDEN");
  }
  const params: Record<string, unknown> = { ...req.query, ...(typeof req.body === "object" && req.body ? req.body : {}) };
  const ref = String(params[s.config.webhookRefParam] ?? "");
  const raw = String(params[s.config.webhookStatusParam] ?? "").toUpperCase();
  const payout = ref ? await prisma.payout.findUnique({ where: { id: ref } }).catch(() => null) : null;
  if (!payout) return res.status(404).type("text/plain").send("UNKNOWN REF");
  const list = (v: string) => v.split(",").map((x) => x.trim().toUpperCase());
  const status = list(s.config.status.successValues).includes(raw) ? "SUCCESS" : list(s.config.status.failureValues).includes(raw) ? "FAILED" : "PENDING";
  await applyOutcome(payout.id, { status, utr: params[s.config.webhookUtrParam] ? String(params[s.config.webhookUtrParam]) : null, vendorRef: null, message: params.message ? String(params.message) : null });
  res.type("text/plain").send("OK");
});

// ---- User -----------------------------------------------------------------------------
export const payoutsRouter = Router();
payoutsRouter.use(authenticate);

payoutsRouter.get("/config", async (_req, res) => {
  const [s, bv] = await Promise.all([payoutSettings(), bankVerifySettings()]);
  const c = s.config;
  res.json({
    available: s.mode !== "OFF",
    minAmount: c.minAmount,
    maxAmount: c.maxAmount,
    dailyLimit: c.dailyLimit,
    feeType: c.feeType,
    feeValue: c.feeValue,
    approval: c.approval,
    autoApproveUpTo: c.autoApproveUpTo,
    requireKyc: c.requireKyc,
    accountVerification: { available: bv.mode !== "OFF", fee: bv.config.feeAmount, required: c.requireVerifiedAccount },
  });
});

payoutsRouter.get("/accounts", async (req, res) => {
  const rows = await prisma.payoutAccount.findMany({ where: { userId: req.user!.userId, isActive: true }, orderBy: { createdAt: "desc" } });
  res.json({ accounts: rows.map(accountView) });
});

const accountSchema = z.object({
  accountNumber: z.string().trim().regex(/^\d{6,18}$/, "Account number must be 6-18 digits"),
  ifsc: z.string().trim().transform((v) => v.toUpperCase()).pipe(z.string().regex(IFSC_RE, "IFSC must look like SBIN0001234")),
  holderName: z.string().trim().min(3).max(100),
  bankName: z.string().trim().max(60).optional().default(""),
});

// Add your own bank account. Verified by penny-drop when available; the bank's name for the
// account is compared with your KYC name.
payoutsRouter.post("/accounts", transactionLimiter, async (req, res) => {
  const parsed = accountSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const userId = req.user!.userId;
  const d = parsed.data;
  if ((await prisma.payoutAccount.count({ where: { userId, isActive: true } })) >= 3) throw new HttpError(400, "At most 3 bank accounts — remove one first");
  const existing = await prisma.payoutAccount.findUnique({ where: { userId_accountNumber_ifsc: { userId, accountNumber: d.accountNumber, ifsc: d.ifsc } } });
  if (existing?.isActive) throw new HttpError(409, "This bank account is already added");

  const kyc = await prisma.kycRequest.findFirst({ where: { userId, status: "APPROVED" }, orderBy: { createdAt: "desc" }, select: { fullName: true } });
  const bv = await bankVerifySettings();
  let verified: boolean | null = null;
  let verifiedName: string | null = null;
  if (bv.mode !== "OFF") {
    const refund = await chargeFee(userId, bv.config.feeAmount, "BANK_VERIFICATION", `Bank account verification XXXX${d.accountNumber.slice(-4)}`);
    const check = await verifyBankAccount(d.accountNumber, d.ifsc, d.holderName).catch((e) => ({ checked: false, valid: false, nameAtBank: null, error: String(e) }));
    if (!check.checked) {
      await refund();
      throw new HttpError(502, `Could not verify the account right now (${check.error ?? "no answer"}). No fee was charged — try again.`);
    }
    verified = check.valid;
    verifiedName = check.nameAtBank;
    if (!check.valid) throw new HttpError(400, `The bank says this account is not valid: ${"error" in check ? check.error : "not found"}`);
  }
  const nameForMatch = verifiedName ?? d.holderName;
  const nameScore = kyc?.fullName ? nameMatchScore(kyc.fullName, nameForMatch) : null;
  const data = { holderName: d.holderName, bankName: d.bankName, verified, verifiedName, nameScore, verifiedAt: verified !== null ? new Date() : null, isActive: true };
  const account = existing
    ? await prisma.payoutAccount.update({ where: { id: existing.id }, data })
    : await prisma.payoutAccount.create({ data: { userId, accountNumber: d.accountNumber, ifsc: d.ifsc, ...data } });
  res.status(201).json({ account: accountView(account) });
});

payoutsRouter.delete("/accounts/:id", async (req, res) => {
  const a = await prisma.payoutAccount.findUnique({ where: { id: String(req.params.id) } });
  if (!a || a.userId !== req.user!.userId) throw new HttpError(404, "Bank account not found");
  await prisma.payoutAccount.update({ where: { id: a.id }, data: { isActive: false } });
  res.json({ ok: true });
});

const payoutSchema = z.object({
  accountId: z.string().uuid(),
  amount: moneyAmount(),
  mode: z.enum(["IMPS", "NEFT"]).default("IMPS"),
  clientRef: clientRefField,
});

payoutsRouter.post("/", transactionLimiter, requirePinIfEnabled, async (req, res) => {
  const parsed = payoutSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const { payout, duplicate } = await requestPayout(req.user!.userId, parsed.data);
  res.status(duplicate ? 200 : 201).json({ payout: payoutView(payout), ...(duplicate ? { duplicate } : {}) });
});

payoutsRouter.get("/", async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const where = { userId: req.user!.userId };
  const [rows, total] = await Promise.all([
    prisma.payout.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * 50, take: 50 }),
    prisma.payout.count({ where }),
  ]);
  const accounts = await prisma.payoutAccount.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.accountId))] } } });
  res.json({ payouts: rows.map((p) => ({ ...payoutView(p), account: accounts.find((a) => a.id === p.accountId) && accountView(accounts.find((a) => a.id === p.accountId)!) })), total, page, pageSize: 50 });
});

payoutsRouter.get("/fee", async (req, res) => {
  const s = await payoutSettings();
  res.json({ fee: payoutFee(s.config, Number(req.query.amount) || 0) });
});

// ---- Admin ------------------------------------------------------------------------------
export const adminPayoutsRouter = Router();
adminPayoutsRouter.use(authenticate, authorize("ADMIN", "MASTER_DISTRIBUTOR", "DISTRIBUTOR"));

adminPayoutsRouter.get("/", async (req, res) => {
  const q = req.query as Record<string, string | undefined>;
  const page = Math.max(1, Number(q.page) || 1);
  const scope = req.user!.role === "ADMIN" ? null : await getDescendantUserIds(req.user!.userId);
  const search = q.search?.trim();
  const users = search
    ? await prisma.user.findMany({ where: { OR: [{ phone: { contains: search } }, { name: { contains: search, mode: "insensitive" } }] }, select: { id: true } })
    : null;
  const where = {
    ...(q.status ? { status: q.status } : {}),
    ...(scope || users ? { userId: { in: (users ? users.map((u) => u.id) : scope!).filter((id) => !scope || scope.includes(id)) } } : {}),
  };
  const [rows, total, counts] = await Promise.all([
    prisma.payout.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * 50, take: 50 }),
    prisma.payout.count({ where }),
    prisma.payout.groupBy({ by: ["status"], where: scope ? { userId: { in: scope } } : {}, _count: true, _sum: { amount: true } }),
  ]);
  const [people, accounts] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, name: true, phone: true, role: true, kycStatus: true } }),
    prisma.payoutAccount.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.accountId))] } } }),
  ]);
  res.json({
    payouts: rows.map((p) => ({ ...payoutView(p), user: people.find((u) => u.id === p.userId) ?? null, account: accounts.find((a) => a.id === p.accountId) ? accountView(accounts.find((a) => a.id === p.accountId)!) : null })),
    total,
    page,
    pageSize: 50,
    counts: Object.fromEntries(counts.map((c) => [c.status, { count: c._count, amount: Number(c._sum.amount ?? 0) }])),
    canAct: req.user!.role === "ADMIN",
  });
});

adminPayoutsRouter.post("/:id/approve", authorize("ADMIN"), async (req, res) => {
  const p = await sendPayout(String(req.params.id), req.user!.userId);
  await logActivity(req, "PAYOUT_APPROVED", { userId: req.user!.userId, details: `${p.id} ₹${Number(p.amount)} → ${p.status}` });
  res.json({ payout: payoutView(p) });
});

adminPayoutsRouter.post("/:id/reject", authorize("ADMIN"), async (req, res) => {
  const reason = z.string().trim().min(3).max(300).safeParse(req.body?.reason);
  if (!reason.success) throw new HttpError(400, "Write the reason (the user sees it)");
  const p = await rejectPayout(String(req.params.id), req.user!.userId, reason.data);
  await logActivity(req, "PAYOUT_REJECTED", { userId: req.user!.userId, details: `${p.id}: ${reason.data}` });
  res.json({ payout: payoutView(p) });
});

adminPayoutsRouter.post("/:id/check-status", authorize("ADMIN"), async (req, res) => {
  res.json({ payout: payoutView(await checkPayout(String(req.params.id))) });
});

// Manual settlement of a payout stuck in PROCESSING, after checking with the vendor.
const markSchema = z.object({ outcome: z.enum(["SUCCESS", "FAILED"]), utr: z.string().trim().max(60).optional(), reason: z.string().trim().max(300).optional() });

adminPayoutsRouter.post("/:id/mark", authorize("ADMIN"), async (req, res) => {
  const parsed = markSchema.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, "outcome must be SUCCESS or FAILED");
  const before = await prisma.payout.findUnique({ where: { id: String(req.params.id) } });
  if (!before || before.status !== "PROCESSING") throw new HttpError(409, "Only a payout in PROCESSING can be marked");
  if (parsed.data.outcome === "SUCCESS" && !parsed.data.utr) throw new HttpError(400, "Enter the bank UTR for a successful payout");
  const p = await applyOutcome(before.id, { status: parsed.data.outcome, utr: parsed.data.utr ?? null, vendorRef: null, message: parsed.data.reason ?? "Marked failed by admin" });
  await logActivity(req, "PAYOUT_MARKED", { userId: req.user!.userId, details: `${p.id} → ${p.status}` });
  res.json({ payout: payoutView(p) });
});
