import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { decryptBuffer, encryptBuffer } from "./crypto";

/**
 * Private file storage (KYC documents). Files are encrypted before they are written, so a
 * copied disk or backup does not expose identity documents, and they are never served
 * statically — only through routes that check who is asking.
 *
 * Local disk under UPLOAD_DIR (default ./uploads, relative to the backend's working directory).
 * For several servers, swap this for object storage (S3-compatible) with the same three
 * functions — planned for Step 7.
 */

const ROOT = path.resolve(process.env.UPLOAD_DIR || "uploads");

function fullPath(key: string) {
  if (!/^[a-z0-9/_-]+$/i.test(key) || key.includes("..")) throw new Error("Bad storage key");
  return path.join(ROOT, key);
}

export function newStorageKey(prefix: string) {
  const d = new Date();
  return `${prefix}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${crypto.randomUUID()}`;
}

export async function putFile(key: string, data: Buffer) {
  const p = fullPath(key);
  await fs.mkdir(path.dirname(p), { recursive: true, mode: 0o700 });
  await fs.writeFile(p, encryptBuffer(data), { mode: 0o600 });
}

export async function getFile(key: string) {
  return decryptBuffer(await fs.readFile(fullPath(key)));
}

export async function deleteFile(key: string) {
  await fs.rm(fullPath(key), { force: true });
}
