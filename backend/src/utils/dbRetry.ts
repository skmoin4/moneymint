/**
 * Retries a database transaction that PostgreSQL aborted because of a write conflict or
 * deadlock (Prisma P2034). Such a transaction was rolled back completely, so running it
 * again is safe. Use it only around pure database work — never around a block that has
 * already called a vendor, or a retry could send the request twice.
 */
export async function withWriteConflictRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if ((err as { code?: string }).code !== "P2034" || i >= attempts) throw err;
      await new Promise((r) => setTimeout(r, 20 * i + Math.random() * 30));
    }
  }
}
