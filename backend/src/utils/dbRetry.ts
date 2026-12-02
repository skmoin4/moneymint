/**
 * Retries a database transaction that was rolled back completely, so running it again is safe:
 * a write conflict / deadlock (Prisma P2034), or no free database connection in time / the
 * transaction ran too long under load (P2028). Use it only around pure database work — never
 * around a block that calls a vendor, or a retry could send the request twice. (Settling after a
 * vendor reply is fine: the settlement claims PENDING → final atomically, so it applies once.)
 */
const RETRYABLE = new Set(["P2034", "P2028"]);
export async function withWriteConflictRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!RETRYABLE.has((err as { code?: string }).code ?? "") || i >= attempts) throw err;
      await new Promise((r) => setTimeout(r, 50 * i + Math.random() * 100));
    }
  }
}

/** Transaction options for money transactions: wait longer for a connection under load. */
export const MONEY_TX = { maxWait: 10_000, timeout: 20_000 } as const;
