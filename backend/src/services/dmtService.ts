import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import { processProviderTransaction, type TransactionSource } from "./transactionEngine";
import { bankVerifySettings, verifyBankAccount } from "./bankVerify";
import { chargeFee } from "./walletOps";
import { nameMatchScore } from "./kyc/identity";

const DMT_OPERATOR_CODE = "DMT";
const UNVERIFIED_REMITTER_LIMIT = 5000;
const VERIFIED_REMITTER_LIMIT = 25000;

export async function registerRemitter(userId: string, name: string, mobileNumber: string) {
  const existing = await prisma.remitter.findUnique({ where: { mobileNumber } });
  if (existing) {
    throw new HttpError(409, "A remitter with this mobile number already exists");
  }
  return prisma.remitter.create({ data: { userId, name, mobileNumber } });
}

export async function verifyRemitter(userId: string, remitterId: string) {
  const remitter = await prisma.remitter.findUnique({ where: { id: remitterId } });
  if (!remitter || remitter.userId !== userId) {
    throw new HttpError(404, "Remitter not found");
  }
  return prisma.remitter.update({ where: { id: remitterId }, data: { isVerified: true } });
}

export async function addBeneficiary(
  userId: string,
  remitterId: string,
  data: { name: string; accountNumber: string; ifsc: string; bankName: string }
) {
  const remitter = await prisma.remitter.findUnique({ where: { id: remitterId } });
  if (!remitter || remitter.userId !== userId) {
    throw new HttpError(404, "Remitter not found");
  }
  return prisma.beneficiary.create({ data: { remitterId, ...data } });
}

/**
 * Penny-drop check of a beneficiary's account: the fee (if any) is charged first and refunded
 * if the vendor gives no definite answer. Stores the bank's name for the account.
 */
export async function verifyBeneficiary(userId: string, remitterId: string, beneficiaryId: string) {
  const remitter = await prisma.remitter.findUnique({ where: { id: remitterId } });
  if (!remitter || remitter.userId !== userId) throw new HttpError(404, "Remitter not found");
  const b = await prisma.beneficiary.findUnique({ where: { id: beneficiaryId } });
  if (!b || b.remitterId !== remitterId) throw new HttpError(404, "Beneficiary not found");
  const settings = await bankVerifySettings();
  if (settings.mode === "OFF") throw new HttpError(400, "Bank account verification is not available");

  const refund = await chargeFee(userId, settings.config.feeAmount, "BANK_VERIFICATION", `Bank account verification ${b.accountNumber.slice(-4).padStart(b.accountNumber.length, "X")}`, b.id);
  let check;
  try {
    check = await verifyBankAccount(b.accountNumber, b.ifsc, b.name);
  } catch (e) {
    await refund();
    throw e;
  }
  if (!check.checked) {
    await refund();
    throw new HttpError(502, `Could not verify the account right now (${check.error ?? "no answer"}). No fee was charged.`);
  }
  const score = check.nameAtBank ? nameMatchScore(b.name, check.nameAtBank) : null;
  const updated = await prisma.beneficiary.update({
    where: { id: b.id },
    data: { verified: check.valid, verifiedName: check.nameAtBank, nameScore: score, verifiedAt: new Date(), verifyRef: check.reference },
  });
  return { beneficiary: updated, valid: check.valid, nameAtBank: check.nameAtBank, nameScore: score, error: check.valid ? null : check.error ?? "Account not found", fee: settings.config.feeAmount };
}

export async function transferToBeneficiary(
  userId: string,
  remitterId: string,
  beneficiaryId: string,
  amount: number,
  mode: "IMPS" | "NEFT",
  source: TransactionSource = "APP",
  clientRef?: string
) {
  const remitter = await prisma.remitter.findUnique({ where: { id: remitterId } });
  if (!remitter || remitter.userId !== userId) {
    throw new HttpError(404, "Remitter not found");
  }

  const limit = remitter.isVerified ? VERIFIED_REMITTER_LIMIT : UNVERIFIED_REMITTER_LIMIT;
  if (amount > limit) {
    throw new HttpError(
      400,
      remitter.isVerified
        ? `Amount exceeds the verified remitter limit of ₹${limit}`
        : `Remitter is not KYC-verified. Limit is ₹${limit} until verified.`
    );
  }

  const beneficiary = await prisma.beneficiary.findUnique({ where: { id: beneficiaryId } });
  if (!beneficiary || beneficiary.remitterId !== remitterId) {
    throw new HttpError(404, "Beneficiary not found");
  }
  if (beneficiary.verified === false) {
    throw new HttpError(400, "This bank account failed verification — check the account number and IFSC", "BENEFICIARY_INVALID");
  }
  const bv = await bankVerifySettings();
  if (bv.mode !== "OFF" && bv.config.requireForDmt && beneficiary.verified !== true) {
    throw new HttpError(400, "Verify this bank account before sending money", "BENEFICIARY_NOT_VERIFIED");
  }

  return processProviderTransaction({
    userId,
    operatorCode: DMT_OPERATOR_CODE,
    identifier: `${beneficiary.accountNumber} - ${beneficiary.name}`,
    amount,
    transactionType: "DMT",
    source,
    clientRef,
    descriptionLabel: `Money transfer (${mode})`,
  });
}
