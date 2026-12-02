import { z } from "zod";
import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import { applySuccessRewards } from "./transactionEngine";
import { assertKycAllowed } from "./kyc/kyc";
import { callSchema, callVendor, pick } from "./integrations/http";
import { loadIntegration } from "./integrations/config";
import { creditWallet } from "./walletOps";
import { notifyUser } from "./notify";
import type { Prisma, Transaction } from "../generated/prisma/client";

/**
 * AEPS (Aadhaar Enabled Payment System): the customer puts a finger on a certified biometric
 * device at the retailer; the RD service on that device returns encrypted PID data, which we
 * pass to the AEPS vendor (switch) with the Aadhaar number and the customer's bank IIN.
 *
 * - Cash withdrawal: the retailer hands over cash; on SUCCESS the same amount is credited to
 *   the retailer's wallet (ledger "AEPS"), plus the AEPS commission. The vendor now owes the
 *   platform that money (recorded on its float as a credit).
 * - Balance enquiry and mini statement: no money moves; the answer is shown to the customer.
 *
 * Aadhaar numbers and PID (biometric) data are never stored or logged: transactions keep the
 * last 4 digits only, and vendor calls go through callVendor (no request logging).
 * Vendor set up in Admin → Integrations → AEPS. MOCK rules: PID errCode must be 0; Aadhaar
 * ending 0000 → "Biometric mismatch"; amount ending in 7 → PENDING (status check → SUCCESS).
 */

const aepsCall = callSchema.extend({
  statusField: z.string().max(200).optional().default("status"),
  successValues: z.string().max(300).optional().default("SUCCESS"),
  failureValues: z.string().max(300).optional().default("FAILED,FAILURE"),
  rrnField: z.string().max(200).optional().default(""), // bank reference (RRN)
  vendorRefField: z.string().max(200).optional().default(""),
  balanceField: z.string().max(200).optional().default(""),
  statementField: z.string().max(200).optional().default(""), // array of entries
});

export const aepsConfigSchema = z.object({
  minWithdrawal: z.number().min(1).default(100),
  maxWithdrawal: z.number().min(1).default(10000),
  // RD service capture options (UIDAI PidOptions). fType: 2 = FMR+FIR is what most AEPS switches want.
  pidOptions: z
    .string()
    .max(1000)
    .default('<PidOptions ver="1.0"><Opts fCount="1" fType="2" iCount="0" pCount="0" format="0" pidVer="2.0" timeout="10000" posh="UNKNOWN" env="P" /></PidOptions>'),
  headers: z.string().max(2000).optional().default(""),
  timeoutSeconds: z.number().int().min(5).max(120).default(60),
  withdraw: aepsCall.prefault({}),
  balance: aepsCall.prefault({}),
  statement: aepsCall.prefault({}),
  status: aepsCall.prefault({}),
});

export async function aepsSettings() {
  return loadIntegration("AEPS", aepsConfigSchema);
}

export type AepsType = "CASH_WITHDRAWAL" | "BALANCE_ENQUIRY" | "MINI_STATEMENT";
const LABEL: Record<AepsType, string> = { CASH_WITHDRAWAL: "AEPS cash withdrawal", BALANCE_ENQUIRY: "AEPS balance enquiry", MINI_STATEMENT: "AEPS mini statement" };

/** Basic checks on the RD service's PID block — the vendor/UIDAI does the real verification. */
export function inspectPid(xml: string) {
  if (xml.length > 100_000) throw new HttpError(400, "Biometric data is too large");
  const resp = /<Resp\b([^>]*)>/i.exec(xml)?.[1] ?? "";
  const attr = (src: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i").exec(src)?.[1] ?? null;
  const errCode = attr(resp, "errCode");
  if (errCode === null) throw new HttpError(400, "Biometric data is not valid PID data from an RD service");
  if (errCode !== "0") throw new HttpError(400, `Fingerprint capture failed: ${attr(resp, "errInfo") || `error ${errCode}`} — capture again`, "BIOMETRIC_CAPTURE_FAILED");
  for (const tag of ["Skey", "Hmac", "Data"]) {
    if (!new RegExp(`<${tag}\\b`, "i").test(xml)) throw new HttpError(400, `Biometric data is incomplete (no ${tag}) — capture again`);
  }
  const device = /<DeviceInfo\b([^>]*)>/i.exec(xml)?.[1] ?? "";
  return { qScore: attr(resp, "qScore"), dpId: attr(device, "dpId"), rdsId: attr(device, "rdsId"), mi: attr(device, "mi") };
}

type Outcome = { status: "SUCCESS" | "FAILED" | "PENDING"; rrn: string | null; vendorRef: string | null; balance: string | null; statement: unknown; message: string | null };

function readOutcome(json: unknown, spec: z.infer<typeof aepsCall>, httpOk: boolean): Outcome {
  const raw = (pick(json, spec.statusField) ?? "").toUpperCase();
  const list = (v: string) => v.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
  const status = httpOk && list(spec.successValues).includes(raw) ? "SUCCESS" : httpOk && list(spec.failureValues).includes(raw) ? "FAILED" : "PENDING";
  let statement: unknown = null;
  if (spec.statementField && json !== undefined) {
    const v = pick(json, spec.statementField);
    try {
      statement = v ? JSON.parse(v) : null;
    } catch {
      statement = v;
    }
  }
  return { status, rrn: pick(json, spec.rrnField), vendorRef: pick(json, spec.vendorRefField), balance: pick(json, spec.balanceField), statement, message: pick(json, spec.errorField) };
}

function mockOutcome(type: AepsType, aadhaar: string, amount: number, txnId: string): Outcome {
  const ref = `MOCKAEPS-${txnId.slice(0, 8)}`;
  if (aadhaar.endsWith("0000")) return { status: "FAILED", rrn: null, vendorRef: ref, balance: null, statement: null, message: "Biometric mismatch — try another finger" };
  if (type === "CASH_WITHDRAWAL" && String(Math.round(amount)).endsWith("7")) return { status: "PENDING", rrn: null, vendorRef: ref, balance: null, statement: null, message: null };
  let seed = 0;
  for (const c of aadhaar) seed = (seed * 31 + c.charCodeAt(0)) % 1_000_000;
  const balance = String(500 + (seed % 45_000));
  const statement =
    type === "MINI_STATEMENT"
      ? [
          { date: "01/12", narration: "UPI/PAYMENT", type: "DR", amount: "250.00" },
          { date: "29/11", narration: "SALARY", type: "CR", amount: "12000.00" },
          { date: "27/11", narration: "ATM WDL", type: "DR", amount: "2000.00" },
        ]
      : null;
  return { status: "SUCCESS", rrn: `${Date.now()}`.slice(-12), vendorRef: ref, balance, statement, message: null };
}

export interface AepsInput {
  type: AepsType;
  aadhaarNumber: string;
  bankIin: string;
  bankName?: string;
  customerMobile: string;
  amount: number;
  pidData: string;
  latitude?: number;
  longitude?: number;
  clientRef?: string;
}

export async function performAeps(userId: string, input: AepsInput, source: string = "APP") {
  await assertKycAllowed(userId);
  const s = await aepsSettings();
  if (s.mode === "OFF") throw new HttpError(503, "AEPS is not available yet");
  if (s.mode === "MOCK" && process.env.NODE_ENV === "production") throw new HttpError(503, "AEPS test mode is disabled on the live server");
  const cfg = s.config;
  const amount = input.type === "CASH_WITHDRAWAL" ? Math.round(input.amount * 100) / 100 : 0;
  if (input.type === "CASH_WITHDRAWAL" && (amount < cfg.minWithdrawal || amount > cfg.maxWithdrawal)) {
    throw new HttpError(400, `Withdrawal must be between ₹${cfg.minWithdrawal} and ₹${cfg.maxWithdrawal}`);
  }
  const pid = inspectPid(input.pidData);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { aepsOutletId: true } });
  if (s.mode === "HTTP" && !user.aepsOutletId) throw new HttpError(400, "Your AEPS outlet is not activated yet — contact the admin");

  const operator = await prisma.operator.findUnique({ where: { code: "AEPS" } });
  if (!operator) throw new HttpError(503, "AEPS is not configured (operator AEPS missing)");
  const mapping = await prisma.operatorApiMapping.findFirst({ where: { operatorId: operator.id, isActive: true }, orderBy: { priority: "asc" } });
  if (!mapping) throw new HttpError(503, "AEPS is not configured (no API linked to the AEPS operator)");

  if (input.clientRef) {
    const existing = await prisma.transaction.findUnique({ where: { userId_clientRef: { userId, clientRef: input.clientRef } } });
    if (existing) return { transaction: existing, duplicate: true };
  }
  const masked = `XXXXXXXX${input.aadhaarNumber.slice(-4)}`;
  let txn: Transaction;
  try {
    txn = await prisma.transaction.create({
      data: {
        userId,
        type: "AEPS",
        operatorId: operator.id,
        apiProviderId: mapping.apiProviderId,
        identifier: masked,
        amount,
        deduction: 0, // AEPS takes nothing from the wallet
        status: "PENDING",
        source,
        clientRef: input.clientRef ?? null,
        apiResponse: { aepsType: input.type, bankIin: input.bankIin, bankName: input.bankName ?? null, device: pid.dpId, rdsId: pid.rdsId } as Prisma.InputJsonValue,
      },
    });
  } catch (err) {
    if (input.clientRef && (err as { code?: string }).code === "P2002") {
      const existing = await prisma.transaction.findUnique({ where: { userId_clientRef: { userId, clientRef: input.clientRef } } });
      if (existing) return { transaction: existing, duplicate: true };
    }
    throw err;
  }

  let out: Outcome;
  if (s.mode === "MOCK") {
    out = mockOutcome(input.type, input.aadhaarNumber, amount, txn.id);
  } else {
    const spec = input.type === "CASH_WITHDRAWAL" ? cfg.withdraw : input.type === "BALANCE_ENQUIRY" ? cfg.balance : cfg.statement;
    const r = await callVendor(
      spec,
      {
        apikey: s.apiKey,
        apisecret: s.apiSecret,
        ref: txn.id,
        outletid: user.aepsOutletId ?? "",
        aadhaar: input.aadhaarNumber,
        mobile: input.customerMobile,
        iin: input.bankIin,
        amount: String(amount),
        piddata: input.pidData,
        pid_encoded: Buffer.from(input.pidData).toString("base64"),
        lat: String(input.latitude ?? ""),
        long: String(input.longitude ?? ""),
      },
      { headers: cfg.headers, timeoutSeconds: cfg.timeoutSeconds }
    );
    if (!r.delivered) out = { status: "FAILED", rrn: null, vendorRef: null, balance: null, statement: null, message: r.error ?? "AEPS vendor not reachable" };
    else if (r.json === undefined) out = { status: "PENDING", rrn: null, vendorRef: null, balance: null, statement: null, message: r.error ?? null };
    else out = readOutcome(r.json, spec, r.answered);
  }
  const transaction = await applyAepsOutcome(txn.id, out);
  return { transaction, duplicate: false };
}

/** Settle an AEPS transaction once (reply, status check or admin). */
export async function applyAepsOutcome(transactionId: string, out: Outcome) {
  const current = await prisma.transaction.findUniqueOrThrow({ where: { id: transactionId } });
  const prev = (current.apiResponse ?? {}) as Record<string, unknown>;
  const response = { ...prev, rrn: out.rrn ?? prev.rrn ?? null, balance: out.balance ?? prev.balance ?? null, statement: out.statement ?? prev.statement ?? null, message: out.message };
  if (out.status === "PENDING") {
    await prisma.transaction.updateMany({
      where: { id: transactionId, status: "PENDING" },
      data: { vendorRefId: out.vendorRef ?? undefined, statusMessage: out.message ?? undefined, apiResponse: response as Prisma.InputJsonValue },
    });
    return prisma.transaction.findUniqueOrThrow({ where: { id: transactionId } });
  }
  const type = (prev.aepsType as AepsType) ?? "CASH_WITHDRAWAL";
  const settled = await prisma.$transaction(async (tx) => {
    const claimed = await tx.transaction.updateMany({
      where: { id: transactionId, status: "PENDING" },
      data: {
        status: out.status,
        providerRefId: out.rrn,
        vendorRefId: out.vendorRef ?? undefined,
        statusMessage: out.message,
        apiResponse: response as Prisma.InputJsonValue,
      },
    });
    if (claimed.count === 0) return null;
    const txn = await tx.transaction.findUniqueOrThrow({ where: { id: transactionId } });
    if (out.status === "SUCCESS" && type === "CASH_WITHDRAWAL" && Number(txn.amount) > 0) {
      const amount = Number(txn.amount);
      // The cash the retailer handed over comes back to their wallet.
      await creditWallet(tx, txn.userId, amount, "AEPS", `AEPS cash withdrawal ${txn.identifier}${out.rrn ? ` (RRN ${out.rrn})` : ""}`, txn.id);
      // The vendor collected it from the customer's bank and owes it to the platform.
      const provider = await tx.apiProvider.update({ where: { id: txn.apiProviderId }, data: { walletBalance: { increment: amount } } });
      await tx.providerWalletEntry.create({
        data: { apiProviderId: txn.apiProviderId, walletSlot: 1, type: "CREDIT", amount, balanceAfter: provider.walletBalance, referenceId: txn.id, description: `AEPS withdrawal collected (${txn.identifier})` },
      });
      const commission = await applySuccessRewards(tx, {
        transactionId: txn.id,
        userId: txn.userId,
        operatorId: txn.operatorId,
        apiProviderId: txn.apiProviderId,
        amount,
        descriptionLabel: LABEL[type],
        identifier: txn.identifier,
        depleteProviderWallet: false,
      });
      if (commission > 0) await tx.transaction.update({ where: { id: txn.id }, data: { commission } });
    }
    return tx.transaction.findUniqueOrThrow({ where: { id: transactionId } });
  });
  // Settled later (status check / admin): tell the retailer.
  if (settled && type === "CASH_WITHDRAWAL" && Date.now() - current.createdAt.getTime() > 5_000) {
    await notifyUser(settled.userId, `AEPS withdrawal of ₹${Number(settled.amount)} ${settled.status === "SUCCESS" ? "succeeded — credited to your wallet" : "failed"}.`, {
      title: "AEPS update",
      data: { type: "TRANSACTION", transactionId: settled.id, status: settled.status },
    });
  }
  return prisma.transaction.findUniqueOrThrow({ where: { id: transactionId } });
}

/** Ask the vendor about a PENDING AEPS withdrawal. */
export async function checkAepsTransaction(txn: Transaction) {
  const s = await aepsSettings();
  let out: Outcome | null = null;
  if (s.mode === "MOCK") out = { status: "SUCCESS", rrn: `${Date.now()}`.slice(-12), vendorRef: txn.vendorRefId, balance: null, statement: null, message: null };
  else if (s.mode === "HTTP" && s.config.status.url) {
    const r = await callVendor(s.config.status, { apikey: s.apiKey, apisecret: s.apiSecret, ref: txn.id, vendorref: txn.vendorRefId ?? "" }, { headers: s.config.headers, timeoutSeconds: s.config.timeoutSeconds });
    if (r.answered && r.json !== undefined) out = readOutcome(r.json, s.config.status, true);
  }
  await prisma.transaction.update({ where: { id: txn.id }, data: { statusCheckCount: { increment: 1 }, lastStatusCheckAt: new Date() } });
  if (!out) return { transaction: await prisma.transaction.findUniqueOrThrow({ where: { id: txn.id } }), checked: false, reason: "No answer from the AEPS vendor" };
  return { transaction: await applyAepsOutcome(txn.id, out), checked: true };
}

/** Major banks' IINs (NPCI) for the bank picker; the vendor's own list can replace it later. */
export const AEPS_BANKS: [string, string][] = [
  ["607152", "State Bank of India"], ["607153", "HDFC Bank"], ["508534", "ICICI Bank"], ["607024", "Axis Bank"],
  ["606985", "Punjab National Bank"], ["607161", "Bank of Baroda"], ["607094", "Canara Bank"], ["607396", "Union Bank of India"],
  ["607387", "Bank of India"], ["607280", "Central Bank of India"], ["607063", "Indian Bank"], ["607126", "Indian Overseas Bank"],
  ["607066", "UCO Bank"], ["607189", "Kotak Mahindra Bank"], ["607095", "IDBI Bank"], ["608001", "Airtel Payments Bank"],
  ["608032", "India Post Payments Bank"], ["608314", "Fino Payments Bank"], ["607198", "Bank of Maharashtra"], ["607105", "Punjab & Sind Bank"],
];
