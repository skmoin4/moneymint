import { Router } from "express";
import { requestSource } from "../utils/requestSource";
import { clientRefField, runOnce } from "../utils/idempotency";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { authenticate } from "../middleware/auth";
import { HttpError } from "../utils/httpError";
import {
  registerRemitter,
  verifyRemitter,
  addBeneficiary,
  transferToBeneficiary,
  verifyBeneficiary,
} from "../services/dmtService";
import { IFSC_RE, bankVerifySettings } from "../services/bankVerify";
import { transactionLimiter } from "../middleware/rateLimiters";
import { requirePinIfEnabled } from "../middleware/requirePin";
import { moneyAmount } from "../utils/money";

export const dmtRouter = Router();

dmtRouter.use(authenticate);

dmtRouter.get("/remitters", async (req, res) => {
  const remitters = await prisma.remitter.findMany({
    where: { userId: req.user!.userId },
    orderBy: { createdAt: "desc" },
  });
  res.json({ remitters });
});

dmtRouter.get("/remitters/search", async (req, res) => {
  const mobileNumber = String(req.query.mobileNumber || "");
  const remitter = await prisma.remitter.findUnique({ where: { mobileNumber } });
  if (!remitter || remitter.userId !== req.user!.userId) {
    return res.json({ remitter: null });
  }
  res.json({ remitter });
});

const registerRemitterSchema = z.object({
  name: z.string().min(2),
  mobileNumber: z.string().min(10).max(15),
});

dmtRouter.post("/remitters", async (req, res) => {
  const parsed = registerRemitterSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const remitter = await registerRemitter(req.user!.userId, parsed.data.name, parsed.data.mobileNumber);
  res.status(201).json({ remitter });
});

dmtRouter.post("/remitters/:id/verify", async (req, res) => {
  const remitter = await verifyRemitter(req.user!.userId, req.params.id);
  res.json({ remitter });
});

dmtRouter.get("/remitters/:id/beneficiaries", async (req, res) => {
  const remitter = await prisma.remitter.findUnique({ where: { id: req.params.id } });
  if (!remitter || remitter.userId !== req.user!.userId) {
    throw new HttpError(404, "Remitter not found");
  }
  const beneficiaries = await prisma.beneficiary.findMany({
    where: { remitterId: req.params.id },
    orderBy: { createdAt: "desc" },
  });
  res.json({ beneficiaries });
});

const addBeneficiarySchema = z.object({
  name: z.string().trim().min(2),
  accountNumber: z.string().trim().regex(/^\d{6,18}$/, "Account number must be 6-18 digits"),
  ifsc: z.string().trim().transform((v) => v.toUpperCase()).pipe(z.string().regex(IFSC_RE, "IFSC must look like SBIN0001234")),
  bankName: z.string().trim().min(2),
  verify: z.boolean().optional(), // run the penny-drop check right away
});

dmtRouter.post("/remitters/:id/beneficiaries", async (req, res) => {
  const parsed = addBeneficiarySchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const { verify, ...data } = parsed.data;
  const beneficiary = await addBeneficiary(req.user!.userId, req.params.id, data);
  if (!verify) return res.status(201).json({ beneficiary });
  try {
    const v = await verifyBeneficiary(req.user!.userId, req.params.id, beneficiary.id);
    res.status(201).json({ ...v, beneficiary: v.beneficiary });
  } catch (e) {
    res.status(201).json({ beneficiary, verifyError: (e as Error).message });
  }
});

// Penny-drop: check the account exists and get the account holder's name from the bank.
dmtRouter.post("/remitters/:id/beneficiaries/:bid/verify", transactionLimiter, async (req, res) => {
  res.json(await verifyBeneficiary(req.user!.userId, String(req.params.id), String(req.params.bid)));
});

// Whether bank verification is on, its fee, and whether transfers require it.
dmtRouter.get("/bank-verification", async (_req, res) => {
  const s = await bankVerifySettings();
  res.json({ available: s.mode !== "OFF", fee: s.config.feeAmount, requiredForTransfer: s.mode !== "OFF" && s.config.requireForDmt });
});

const transferSchema = z.object({
  remitterId: z.string().uuid(),
  beneficiaryId: z.string().uuid(),
  amount: moneyAmount(),
  mode: z.enum(["IMPS", "NEFT"]),
  clientRef: clientRefField,
});

dmtRouter.post("/transfer", transactionLimiter, requirePinIfEnabled, async (req, res) => {
  const parsed = transferSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, JSON.stringify(parsed.error.flatten()));
  }
  const { remitterId, beneficiaryId, amount, mode, clientRef } = parsed.data;
  const userId = req.user!.userId;
  const { transaction, duplicate } = await runOnce(userId, clientRef, () =>
    transferToBeneficiary(userId, remitterId, beneficiaryId, amount, mode, requestSource(req), clientRef)
  );
  res.status(duplicate ? 200 : 201).json({ transaction, ...(duplicate ? { duplicate } : {}) });
});
