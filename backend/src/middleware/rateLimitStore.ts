import type { Options, Store, IncrementResponse } from "express-rate-limit";
import { prisma } from "../config/prisma";

/**
 * express-rate-limit store kept in PostgreSQL, so every API server counts against the same
 * limit (the default memory store gives each server its own counters, and a restart resets
 * them). One upsert per request; expired rows are deleted by the cleanup job.
 *
 * RATE_LIMIT_STORE=memory switches back to per-process counters (single server, tests).
 */
export class PostgresRateLimitStore implements Store {
  prefix: string;
  localKeys = false;
  private windowMs = 60_000;

  constructor(prefix: string) {
    this.prefix = prefix;
  }

  init(options: Options) {
    this.windowMs = options.windowMs;
  }

  private k(key: string) {
    return `${this.prefix}:${key}`;
  }

  async increment(key: string): Promise<IncrementResponse> {
    const rows = await prisma.$queryRaw<{ hits: number; resetAt: Date }[]>`
      INSERT INTO "RateLimitHit" ("key", "hits", "resetAt")
      VALUES (${this.k(key)}, 1, now() + (${this.windowMs} * interval '1 millisecond'))
      ON CONFLICT ("key") DO UPDATE SET
        "hits" = CASE WHEN "RateLimitHit"."resetAt" <= now() THEN 1 ELSE "RateLimitHit"."hits" + 1 END,
        "resetAt" = CASE WHEN "RateLimitHit"."resetAt" <= now() THEN now() + (${this.windowMs} * interval '1 millisecond') ELSE "RateLimitHit"."resetAt" END
      RETURNING "hits", "resetAt"`;
    return { totalHits: Number(rows[0].hits), resetTime: rows[0].resetAt };
  }

  async decrement(key: string) {
    await prisma.$executeRaw`UPDATE "RateLimitHit" SET "hits" = GREATEST("hits" - 1, 0) WHERE "key" = ${this.k(key)}`;
  }

  async resetKey(key: string) {
    await prisma.$executeRaw`DELETE FROM "RateLimitHit" WHERE "key" = ${this.k(key)}`;
  }

  async get(key: string) {
    const row = await prisma.rateLimitHit.findUnique({ where: { key: this.k(key) } });
    if (!row || row.resetAt <= new Date()) return undefined;
    return { totalHits: row.hits, resetTime: row.resetAt };
  }
}

/** Store for a limiter: shared (database) unless RATE_LIMIT_STORE=memory. */
export function limiterStore(prefix: string) {
  return process.env.RATE_LIMIT_STORE === "memory" ? undefined : new PostgresRateLimitStore(prefix);
}

export async function cleanupRateLimits() {
  await prisma.rateLimitHit.deleteMany({ where: { resetAt: { lt: new Date(Date.now() - 60_000) } } });
}
