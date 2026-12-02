import { Router } from "express";
import { z } from "zod";
import { authenticate, authorize } from "../middleware/auth";
import { HttpError } from "../utils/httpError";
import { prisma } from "../config/prisma";
import { AEPS_BANKS, aepsSettings, performAeps, type AepsType } from "../services/aepsService";
import { transactionLimiter } from "../middleware/rateLimiters";
import { requirePinIfEnabled } from "../middleware/requirePin";
import { requestSource } from "../utils/requestSource";
import { clientRefField } from "../utils/idempotency";
import { isValidAadhaar } from "../services/kyc/identity";
import { logActivity } from "../utils/activityLog";
import { moneyAmount } from "../utils/money";

export const aepsRouter = Router();
aepsRouter.use(authenticate);

// What the app / panel needs to capture a fingerprint and pick the bank.
aepsRouter.get("/config", async (req, res) => {
  const s = await aepsSettings();
  const me = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { aepsOutletId: true } });
  res.json({
    available: s.mode !== "OFF",
    outletActive: s.mode === "MOCK" || Boolean(me?.aepsOutletId),
    minWithdrawal: s.config.minWithdrawal,
    maxWithdrawal: s.config.maxWithdrawal,
    pidOptions: s.config.pidOptions,
  });
});

aepsRouter.get("/banks", (_req, res) => {
  res.json({ banks: AEPS_BANKS.map(([iin, name]) => ({ iin, name })) });
});

const base = z.object({
  aadhaarNumber: z.string().regex(/^\d{12}$/, "Aadhaar number must be 12 digits"),
  bankIin: z.string().regex(/^\d{6}$/, "Choose the customer's bank"),
  bankName: z.string().max(80).optional(),
  customerMobile: z.string().regex(/^[6-9]\d{9}$/, "Customer mobile must be 10 digits"),
  pidData: z.string().min(50, "Capture the fingerprint first"),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  clientRef: clientRefField,
});

function handler(type: AepsType) {
  const schema = type === "CASH_WITHDRAWAL" ? base.extend({ amount: moneyAmount() }) : base;
  return async (req: import("express").Request, res: import("express").Response) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
    const d = parsed.data as z.infer<typeof base> & { amount?: number };
    if (!isValidAadhaar(d.aadhaarNumber)) throw new HttpError(400, "This is not a valid Aadhaar number — please check it");
    const { transaction, duplicate } = await performAeps(req.user!.userId, { ...d, type, amount: d.amount ?? 0 }, requestSource(req));
    const r = (transaction.apiResponse ?? {}) as Record<string, unknown>;
    res.status(duplicate ? 200 : 201).json({
      transaction,
      ...(duplicate ? { duplicate } : {}),
      receipt: { aepsType: type, rrn: r.rrn ?? null, balance: r.balance ?? null, statement: r.statement ?? null, bankName: r.bankName ?? null, message: transaction.statusMessage },
    });
  };
}

aepsRouter.post("/withdrawal", transactionLimiter, requirePinIfEnabled, handler("CASH_WITHDRAWAL"));
aepsRouter.post("/balance-enquiry", transactionLimiter, handler("BALANCE_ENQUIRY"));
aepsRouter.post("/mini-statement", transactionLimiter, handler("MINI_STATEMENT"));

// Admin: set a retailer's AEPS outlet id (given by the AEPS vendor after onboarding).
aepsRouter.put("/outlets/:userId", authorize("ADMIN"), async (req, res) => {
  const v = z.string().trim().max(60).nullable().safeParse(req.body?.outletId ?? null);
  if (!v.success) throw new HttpError(400, "outletId must be text");
  const u = await prisma.user.update({ where: { id: String(req.params.userId) }, data: { aepsOutletId: v.data || null } }).catch(() => null);
  if (!u) throw new HttpError(404, "User not found");
  await logActivity(req, "AEPS_OUTLET_SET", { userId: req.user!.userId, details: `${u.phone} → ${v.data ?? "(none)"}` });
  res.json({ ok: true, aepsOutletId: u.aepsOutletId });
});
