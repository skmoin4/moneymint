import crypto from "crypto";

/**
 * Encryption for personal data at rest (Aadhaar numbers, KYC documents).
 *
 * Key: DATA_ENCRYPTION_KEY — 32 bytes as 64 hex characters or base64. Required when
 * NODE_ENV=production. In development, when unset, a key is derived from JWT_SECRET (with a
 * warning) — changing JWT_SECRET then makes earlier encrypted data unreadable.
 *
 * Format of encrypted strings: "v1:" + base64(iv[12] | tag[16] | ciphertext). Buffers use the
 * same layout with a 2-byte "v1" header. The version prefix leaves room for key rotation.
 */

function loadKey(): Buffer {
  const raw = (process.env.DATA_ENCRYPTION_KEY ?? "").trim();
  if (raw) {
    const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
    if (key.length !== 32) throw new Error("DATA_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)");
    return key;
  }
  if (process.env.NODE_ENV === "production") throw new Error("DATA_ENCRYPTION_KEY must be set in production");
  console.warn("DATA_ENCRYPTION_KEY is not set: deriving a development key from JWT_SECRET (do not use on a live server)");
  return Buffer.from(crypto.hkdfSync("sha256", process.env.JWT_SECRET ?? "", "moneymint", "data-encryption-dev", 32));
}

const MASTER = loadKey();
const ENC_KEY = Buffer.from(crypto.hkdfSync("sha256", MASTER, "", "encrypt-v1", 32));
const HASH_KEY = Buffer.from(crypto.hkdfSync("sha256", MASTER, "", "lookup-hash-v1", 32));
const HEADER = Buffer.from("v1");

export function encryptBuffer(plain: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", ENC_KEY, iv);
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([HEADER, iv, c.getAuthTag(), body]);
}

export function decryptBuffer(blob: Buffer): Buffer {
  if (!blob.subarray(0, 2).equals(HEADER)) throw new Error("Unknown encryption format");
  const iv = blob.subarray(2, 14);
  const tag = blob.subarray(14, 30);
  const d = crypto.createDecipheriv("aes-256-gcm", ENC_KEY, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(blob.subarray(30)), d.final()]);
}

export function encryptText(plain: string) {
  return `v1:${encryptBuffer(Buffer.from(plain, "utf8")).subarray(2).toString("base64")}`;
}

export function decryptText(value: string) {
  if (!value.startsWith("v1:")) throw new Error("Unknown encryption format");
  return decryptBuffer(Buffer.concat([HEADER, Buffer.from(value.slice(3), "base64")])).toString("utf8");
}

/** Keyed hash for equality lookups (same Aadhaar on two accounts) without storing the value. */
export function lookupHash(value: string) {
  return crypto.createHmac("sha256", HASH_KEY).update(value).digest("hex");
}
