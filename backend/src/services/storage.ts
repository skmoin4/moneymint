import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { decryptBuffer, encryptBuffer } from "./crypto";

/**
 * Private file storage (KYC documents). Files are encrypted before they leave this process,
 * so neither a copied disk/backup nor the storage provider can read identity documents, and
 * they are never served publicly — only through routes that check who is asking.
 *
 * STORAGE_DRIVER=local (default): files under UPLOAD_DIR (default ./uploads) — fine for one server.
 * STORAGE_DRIVER=s3: any S3-compatible bucket (AWS S3 Mumbai, Cloudflare R2, DigitalOcean
 *   Spaces Bangalore, MinIO) — needed when several API servers run. Settings: S3_BUCKET,
 *   S3_REGION, S3_ENDPOINT (not for AWS), S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
 *   S3_FORCE_PATH_STYLE=true (MinIO).
 */

interface Driver {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

function checkKey(key: string) {
  if (!/^[a-z0-9/_-]+$/i.test(key) || key.includes("..")) throw new Error("Bad storage key");
  return key;
}

function localDriver(): Driver {
  const root = path.resolve(process.env.UPLOAD_DIR || "uploads");
  const full = (key: string) => path.join(root, checkKey(key));
  return {
    async put(key, data) {
      await fs.mkdir(path.dirname(full(key)), { recursive: true, mode: 0o700 });
      await fs.writeFile(full(key), data, { mode: 0o600 });
    },
    get: (key) => fs.readFile(full(key)),
    remove: (key) => fs.rm(full(key), { force: true }),
  };
}

function s3Driver(): Driver {
  const bucket = process.env.S3_BUCKET;
  if (!bucket) throw new Error("STORAGE_DRIVER=s3 needs S3_BUCKET");
  const client = new S3Client({
    region: process.env.S3_REGION || "auto",
    endpoint: process.env.S3_ENDPOINT || undefined,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
    credentials:
      process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
        ? { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY }
        : undefined,
  });
  return {
    async put(key, data) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: checkKey(key), Body: data, ContentType: "application/octet-stream" }));
    },
    async get(key) {
      const r = await client.send(new GetObjectCommand({ Bucket: bucket, Key: checkKey(key) }));
      return Buffer.from(await r.Body!.transformToByteArray());
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: checkKey(key) }));
    },
  };
}

let driver: Driver | null = null;
const current = () => (driver ??= process.env.STORAGE_DRIVER === "s3" ? s3Driver() : localDriver());

/** For tests and the migration script: use a specific driver. */
export function storageDriver(kind: "local" | "s3") {
  return kind === "s3" ? s3Driver() : localDriver();
}

export function newStorageKey(prefix: string) {
  const d = new Date();
  return `${prefix}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${crypto.randomUUID()}`;
}

export async function putFile(key: string, data: Buffer) {
  await current().put(key, encryptBuffer(data));
}

export async function getFile(key: string) {
  return decryptBuffer(await current().get(key));
}

export async function deleteFile(key: string) {
  await current().remove(key);
}
