import { z } from "zod";

/** Largest single amount a service accepts (₹1 crore); route-specific limits can be lower. */
export const MAX_AMOUNT = 10_000_000;
/** Float movements (admin self-fund, wallet transfers down the chain, vendor float): ₹100 crore. */
export const MAX_FLOAT_AMOUNT = 1_000_000_000;

/** True when the number has at most 2 decimal places (whole paise). */
export const isWholePaise = (n: number) => Number.isFinite(n) && Math.abs(Math.round(n * 100) - n * 100) < 1e-6;

/**
 * A rupee amount from a request. Money columns hold 2 decimals, so an amount like 0.005 would be
 * rounded differently in the wallet and the ledger (and 0.001 would become a ₹0 transaction):
 * such amounts are refused instead of rounded.
 */
export const moneyAmount = (max = MAX_AMOUNT) =>
  z
    .number()
    .positive("Amount must be more than 0")
    .max(max, `Amount can be at most ₹${max}`)
    .refine(isWholePaise, "Amount can have at most 2 decimal places");

/** Same, for query-string / form input (partner API). */
export const moneyAmountCoerced = (max = MAX_AMOUNT) =>
  z.coerce
    .number()
    .positive("Amount must be more than 0")
    .max(max, `Amount can be at most ₹${max}`)
    .refine(isWholePaise, "Amount can have at most 2 decimal places");

/** A fee or other non-negative money setting (may be 0). */
export const moneySetting = (max: number) => z.number().min(0).max(max).refine(isWholePaise, "At most 2 decimal places");
