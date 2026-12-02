import { z } from "zod";
import { moneySetting } from "../utils/money";
import { callSchema, callVendor, pick } from "./integrations/http";
import { loadIntegration } from "./integrations/config";

/**
 * Bank account verification ("penny-drop"): the vendor sends ₹1 to the account and returns the
 * name the bank has for it. Used before money transfers (DMT beneficiaries) and payouts, so a
 * typo in the account number never sends money to a stranger.
 *
 * Vendors: Cashfree, Razorpay (Fund Account Validation), Decentro, Surepass... configured in
 * Admin → Integrations → Bank verification. MOCK rules: account ending 0000 → does not exist;
 * ending 1111 → valid, name "SOMEONE ELSE"; anything else → valid with the given name.
 */
export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

export const bankVerifyConfigSchema = z.object({
  feeAmount: moneySetting(100).default(0), // charged to the user's wallet per check
  requireForDmt: z.boolean().default(false), // transfers only to verified beneficiaries
  headers: z.string().max(2000).optional().default(""),
  timeoutSeconds: z.number().int().min(3).max(60).default(30),
  verify: callSchema.extend({
    nameField: z.string().max(200).optional().default(""),
    refField: z.string().max(200).optional().default(""),
  }).prefault({}),
});
export type BankVerifyConfig = z.infer<typeof bankVerifyConfigSchema>;

export interface BankCheck {
  /** false = the vendor gave no definite answer (down, timeout) — don't treat as invalid. */
  checked: boolean;
  valid: boolean;
  nameAtBank: string | null;
  reference: string | null;
  error?: string;
}

export async function bankVerifySettings() {
  return loadIntegration("BANK_VERIFY", bankVerifyConfigSchema);
}

export async function verifyBankAccount(accountNumber: string, ifsc: string, name: string): Promise<BankCheck> {
  const s = await bankVerifySettings();
  if (s.mode === "OFF") return { checked: false, valid: false, nameAtBank: null, reference: null, error: "Bank verification is not set up" };
  if (s.mode === "MOCK") {
    if (process.env.NODE_ENV === "production") return { checked: false, valid: false, nameAtBank: null, reference: null, error: "Test mode is disabled on the live server" };
    if (accountNumber.endsWith("0000")) return { checked: true, valid: false, nameAtBank: null, reference: `mock-${Date.now()}`, error: "Account does not exist" };
    return { checked: true, valid: true, nameAtBank: accountNumber.endsWith("1111") ? "SOMEONE ELSE" : name.toUpperCase(), reference: `mock-${Date.now()}` };
  }
  const r = await callVendor(s.config.verify, { apikey: s.apiKey, apisecret: s.apiSecret, account: accountNumber, ifsc, name }, { headers: s.config.headers, timeoutSeconds: s.config.timeoutSeconds });
  if (!r.answered) return { checked: false, valid: false, nameAtBank: null, reference: null, error: r.error };
  return {
    checked: true,
    valid: r.success,
    nameAtBank: r.success ? pick(r.json, s.config.verify.nameField) : null,
    reference: pick(r.json, s.config.verify.refField),
    error: r.error,
  };
}
