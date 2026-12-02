import { prisma } from "../config/prisma";
import { HttpError } from "../utils/httpError";
import type { LedgerReferenceType, Prisma } from "../generated/prisma/client";

type Tx = Prisma.TransactionClient;

/** Debit a wallet with its ledger line in the given DB transaction; throws (rolls back) if it goes negative. */
export async function debitWallet(tx: Tx, userId: string, amount: number, referenceType: LedgerReferenceType, description: string, referenceId?: string) {
  const wallet = await tx.wallet.update({ where: { userId }, data: { balance: { decrement: amount } } });
  if (wallet.balance.lessThan(0)) throw new HttpError(400, "Insufficient balance");
  await tx.ledgerEntry.create({ data: { walletId: wallet.id, type: "DEBIT", amount, balanceAfter: wallet.balance, referenceType, referenceId, description } });
  return wallet;
}

export async function creditWallet(tx: Tx, userId: string, amount: number, referenceType: LedgerReferenceType, description: string, referenceId?: string) {
  const wallet = await tx.wallet.update({ where: { userId }, data: { balance: { increment: amount } } });
  await tx.ledgerEntry.create({ data: { walletId: wallet.id, type: "CREDIT", amount, balanceAfter: wallet.balance, referenceType, referenceId, description } });
  return wallet;
}

/** Charge a small fee (own DB transaction). Returns a function that refunds it once. */
export async function chargeFee(userId: string, amount: number, referenceType: LedgerReferenceType, description: string, referenceId?: string) {
  if (amount <= 0) return async () => undefined;
  await prisma.$transaction((tx) => debitWallet(tx, userId, amount, referenceType, description, referenceId));
  let refunded = false;
  return async () => {
    if (refunded) return;
    refunded = true;
    await prisma.$transaction((tx) => creditWallet(tx, userId, amount, "REFUND", `Refund: ${description}`, referenceId));
  };
}
