import { Router } from "express";
import { prisma } from "../config/prisma";
import { authenticate, authorize } from "../middleware/auth";
import { runChecks } from "../services/monitor";
import { alertChannels, sendAlert } from "../services/alerts";
import { INSTANCE_ID } from "../services/jobLock";

// Admin "System Health": the monitor's checks right now, recent alerts, background jobs.
export const systemHealthRouter = Router();
systemHealthRouter.use(authenticate, authorize("ADMIN"));

const started = Date.now();

systemHealthRouter.get("/", async (_req, res) => {
  const [checks, events, leases] = await Promise.all([
    runChecks(),
    prisma.alertEvent.findMany({ orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.jobLease.findMany({ orderBy: { name: "asc" } }),
  ]);
  res.json({
    checks,
    alerts: events,
    jobs: leases.map((l) => ({ name: l.name, owner: l.owner, expiresAt: l.expiresAt, healthy: l.expiresAt.getTime() > Date.now() - 5 * 60_000 })),
    channels: alertChannels(),
    server: {
      mode: process.env.NODE_ENV ?? "development",
      version: process.env.APP_VERSION || null,
      instance: INSTANCE_ID,
      uptimeSeconds: Math.round((Date.now() - started) / 1000),
      node: process.version,
    },
  });
});

systemHealthRouter.post("/test-alert", async (_req, res) => {
  const ch = alertChannels();
  if (!ch.telegram && !ch.webhook) {
    return res.status(400).json({ error: "No alert channel set — add ALERT_TELEGRAM_BOT_TOKEN + ALERT_TELEGRAM_CHAT_ID or ALERT_WEBHOOK_URL to the server environment" });
  }
  const delivered = await sendAlert("test", "test", "Test alert from System Health — alerts are working.");
  res.json({ delivered });
});
