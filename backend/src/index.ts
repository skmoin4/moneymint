import "dotenv/config";
import cluster from "node:cluster";
import { validateEnv } from "./config/env";

// Stop before anything else loads if the live-server configuration is unsafe.
try {
  const { mode, warnings } = validateEnv();
  for (const w of warnings) console.warn(`[config] ${w}`);
  if (mode !== "development") console.log(`[config] running in ${mode} mode`);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

/* eslint-disable @typescript-eslint/no-require-imports */

// API_WORKERS=N runs N API processes sharing the port (Node uses one CPU core per process).
// Safe because rate-limit counters live in PostgreSQL and background jobs run under a DB lease
// (one process at a time). Keep API_WORKERS × DB_POOL_SIZE (default 20) below Postgres
// max_connections (default 100) minus ~10.
const WORKERS = Math.max(1, Math.min(32, Number(process.env.API_WORKERS) || 1));
if (WORKERS > 1 && cluster.isPrimary) runPrimary(WORKERS);
else runServer();

function runPrimary(n: number) {
  console.log(`Starting ${n} API workers`);
  let stopping = false;
  const fork = () => cluster.fork();
  for (let i = 0; i < n; i++) fork();
  cluster.on("exit", (worker, code, signal) => {
    if (stopping) {
      if (Object.keys(cluster.workers ?? {}).length === 0) {
        console.log("All workers stopped");
        process.exit(0);
      }
      return;
    }
    // A crashed worker is replaced (after a short pause, so a crash loop doesn't spin).
    console.error(`Worker ${worker.process.pid} exited (${signal ?? code}); starting a new one`);
    setTimeout(fork, 1000);
  });
  const stop = (sig: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    console.log(`${sig} received: stopping workers (each finishes its requests in flight)`);
    for (const w of Object.values(cluster.workers ?? {})) w?.process.kill(sig);
    setTimeout(() => process.exit(1), 30_000).unref();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}

function runServer() {
  const { createApp } = require("./app") as typeof import("./app");
  const { prisma } = require("./config/prisma") as typeof import("./config/prisma");
  const { startPartnerCallbackWorker } = require("./services/partnerCallbacks") as typeof import("./services/partnerCallbacks");
  const { startStatusPoller } = require("./services/statusPoller") as typeof import("./services/statusPoller");
  const { backfillLegacyAadhaar } = require("./services/kyc/kyc") as typeof import("./services/kyc/kyc");
  const { startExclusiveJob } = require("./services/jobLock") as typeof import("./services/jobLock");
  const { cleanupExpired } = require("./services/cleanup") as typeof import("./services/cleanup");
  const { monitorTick } = require("./services/monitor") as typeof import("./services/monitor");
  const { payoutStatusTick } = require("./services/payouts") as typeof import("./services/payouts");

  const app = createApp();
  const port = Number(process.env.PORT || 4000);
  const server = app.listen(port, () => {
    console.log(`Server running on http://localhost:${port}${cluster.isWorker ? ` (worker ${process.pid})` : ""}`);
    startStatusPoller();
    // One-off data fix: run it in one process only.
    if (!cluster.isWorker || cluster.worker?.id === 1) backfillLegacyAadhaar().catch((err) => console.error("KYC backfill failed", err));
    startPartnerCallbackWorker();
    startExclusiveJob("cleanup", 10 * 60_000, cleanupExpired);
    if (process.env.DISABLE_MONITOR !== "true") startExclusiveJob("monitor", 5 * 60_000, monitorTick);
    startExclusiveJob("payout-status", 60_000, payoutStatusTick);
  });

  // Graceful stop (deploys, restarts): finish requests in flight — a recharge being sent to a
  // vendor must not be cut off halfway — then close the database pool. Forced after 25 s.
  let stopping = false;
  function shutdown(signal: string) {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received: closing (waiting for requests in flight)`);
    const force = setTimeout(() => {
      console.error("Forced exit after 25 s");
      process.exit(1);
    }, 25_000);
    force.unref();
    server.close(async () => {
      await prisma.$disconnect().catch(() => null);
      console.log("Closed cleanly");
      process.exit(0);
    });
    server.closeIdleConnections?.();
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("unhandledRejection", (reason) => console.error(JSON.stringify({ t: new Date().toISOString(), level: "error", unhandledRejection: String((reason as Error)?.stack ?? reason).slice(0, 4000) })));
}
