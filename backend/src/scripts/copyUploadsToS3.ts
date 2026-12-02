/**
 * One-time move of KYC files from local disk to S3-compatible storage (before switching
 * STORAGE_DRIVER=s3). Copies every stored file as-is (it is already encrypted), verifies it,
 * and leaves the local files in place. Safe to run again.
 *
 *   node dist/scripts/copyUploadsToS3.js
 */
import "dotenv/config";
import { prisma } from "../config/prisma";
import { storageDriver } from "../services/storage";

async function main() {
  const local = storageDriver("local");
  const s3 = storageDriver("s3");
  const docs = await prisma.kycDocument.findMany({ select: { storageKey: true } });
  let copied = 0;
  for (const d of docs) {
    const data = await local.get(d.storageKey);
    await s3.put(d.storageKey, data);
    if (!(await s3.get(d.storageKey)).equals(data)) throw new Error(`Verification failed for ${d.storageKey}`);
    copied++;
  }
  console.log(`Copied and verified ${copied} file(s). Now set STORAGE_DRIVER=s3 and restart.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
