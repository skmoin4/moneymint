import { prisma } from "../../config/prisma";
import { HttpError } from "../../utils/httpError";
import { encryptText, lookupHash } from "../crypto";

export const KYC_DOCUMENTS = [
  { type: "PAN_CARD", label: "PAN card", required: true, imagesOnly: false },
  { type: "AADHAAR_FRONT", label: "Aadhaar card — front", required: true, imagesOnly: false },
  { type: "AADHAAR_BACK", label: "Aadhaar card — back", required: true, imagesOnly: false },
  { type: "PHOTO", label: "Your photo (selfie)", required: true, imagesOnly: true },
  { type: "SHOP_PHOTO", label: "Shop photo", required: false, imagesOnly: true },
  { type: "BANK_PROOF", label: "Cancelled cheque / passbook", required: false, imagesOnly: false },
] as const;

export type KycDocType = (typeof KYC_DOCUMENTS)[number]["type"];
export const MAX_DOC_BYTES = 5 * 1024 * 1024;

/** File type from the content itself (the client's file name / MIME type are not trusted). */
export function detectFileType(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (buf.length > 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return { mime: "application/pdf", ext: "pdf" };
  return null;
}

/**
 * When the admin turns on "KYC required for services" (setting kycRequiredForServices), money
 * services (recharge, bills, DMT, AEPS) need an approved KYC. Admins are exempt.
 */
export async function assertKycAllowed(userId: string) {
  const setting = await prisma.systemSetting.findUnique({ where: { key: "kycRequiredForServices" } });
  if (setting?.value !== "true") return;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { kycStatus: true, role: true } });
  if (!user || user.role === "ADMIN" || user.kycStatus === "APPROVED") return;
  const why =
    user.kycStatus === "PENDING" ? "Your KYC is under review — services unlock once it is approved." : "Complete your KYC to use this service.";
  throw new HttpError(403, why, "KYC_REQUIRED");
}

/**
 * Older rows kept the Aadhaar number as typed. Encrypt them and clear the plaintext column.
 * Runs at startup; a no-op once done.
 */
export async function backfillLegacyAadhaar() {
  const rows = await prisma.kycRequest.findMany({ where: { aadhaarNumber: { not: null } }, select: { id: true, aadhaarNumber: true } });
  for (const r of rows) {
    const n = (r.aadhaarNumber ?? "").replace(/\D/g, "");
    await prisma.kycRequest.update({
      where: { id: r.id },
      data: n
        ? { aadhaarNumber: null, aadhaarLast4: n.slice(-4), aadhaarEncrypted: encryptText(n), aadhaarHash: lookupHash(n) }
        : { aadhaarNumber: null },
    });
  }
  if (rows.length) console.log(`KYC: encrypted ${rows.length} legacy Aadhaar number(s)`);
}
