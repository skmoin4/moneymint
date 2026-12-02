import { Router } from "express";
import { prisma } from "../config/prisma";

export const healthRouter = Router();

// Liveness: the process answers (no database call) — for container restarts.
healthRouter.get("/live", (_req, res) => {
  res.json({ status: "ok" });
});

// Readiness: the database answers — load balancers and uptime monitors use this.
healthRouter.get("/", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", db: "connected" });
  } catch (err) {
    res.status(503).json({ status: "error", db: "disconnected" });
  }
});
