import "dotenv/config";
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
  console.log(`Server running on http://localhost:${port}`);
  startStatusPoller();
  backfillLegacyAadhaar().catch((err) => console.error("KYC backfill failed", err));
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
