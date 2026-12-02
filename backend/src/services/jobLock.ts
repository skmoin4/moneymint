import crypto from "crypto";
import { prisma } from "../config/prisma";

/** This process's identity for job leases. */
export const INSTANCE_ID = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;

/**
 * Takes (or renews) the named lease for `ttlMs` if it is free, expired or already ours.
 * Only the holder runs the job, so with several API servers a background job (status
 * poller, partner callbacks) runs on one of them at a time; if that server stops, the lease
 * expires and another server takes over.
 */
export async function acquireLease(name: string, ttlMs: number, owner = INSTANCE_ID): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ owner: string }[]>`
    INSERT INTO "JobLease" ("name", "owner", "expiresAt")
    VALUES (${name}, ${owner}, now() + (${ttlMs} * interval '1 millisecond'))
    ON CONFLICT ("name") DO UPDATE SET "owner" = ${owner}, "expiresAt" = now() + (${ttlMs} * interval '1 millisecond')
    WHERE "JobLease"."expiresAt" < now() OR "JobLease"."owner" = ${owner}
    RETURNING "owner"`;
  return rows.length === 1;
}

/** Runs `fn` every `intervalMs` on whichever server holds the job's lease. */
export function startExclusiveJob(name: string, intervalMs: number, fn: () => Promise<void>) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      if (await acquireLease(name, intervalMs * 3)) await fn();
    } catch (err) {
      console.error(`job ${name} failed`, err);
    } finally {
      running = false;
    }
  };
  setInterval(() => void tick(), intervalMs).unref();
}
