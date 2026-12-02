import fs from "fs";
import path from "path";
import { prisma } from "../config/prisma";
import { setAlert } from "./alerts";

/**
 * Health checks run every 5 minutes on one server (startExclusiveJob "monitor"). Each check
 * returns null when fine. Thresholds can be tuned with the env variables named below.
 */
type Problem = { level: "critical" | "warning"; message: string } | null;
export interface CheckResult {
  key: string;
  label: string;
  problem: Problem;
  detail: string;
}

const num = (name: string, def: number) => (Number.isFinite(Number(process.env[name])) && process.env[name] !== "" && process.env[name] !== undefined ? Number(process.env[name]) : def);

export async function runChecks(): Promise<CheckResult[]> {
  const now = Date.now();
  const out: CheckResult[] = [];

  // 1. Transactions stuck in PENDING (the vendor never confirmed) — money is on hold.
  const stuckMin = num("ALERT_PENDING_MINUTES", 30);
  const stuck = await prisma.transaction.count({ where: { status: "PENDING", createdAt: { lt: new Date(now - stuckMin * 60_000) } } });
  out.push({
    key: "pending-transactions",
    label: "Pending transactions",
    detail: `${stuck} pending for more than ${stuckMin} min`,
    problem: stuck > 0 ? { level: stuck >= 20 ? "critical" : "warning", message: `${stuck} transaction(s) PENDING for over ${stuckMin} minutes — check Pendings` } : null,
  });

  // 2. Vendor float running out (transactions fail over / fail when it is gone).
  const minFloat = num("ALERT_VENDOR_FLOAT_BELOW", 5000);
  const low = await prisma.apiProvider.findMany({
    where: { isActive: true, integrationType: "HTTP", walletBalance: { lt: minFloat } },
    select: { name: true, walletBalance: true },
  });
  out.push({
    key: "vendor-float",
    label: "API (vendor) balance",
    detail: low.length ? low.map((p) => `${p.name} ₹${Number(p.walletBalance)}`).join(", ") : `all live APIs above ₹${minFloat}`,
    problem: low.length ? { level: low.some((p) => Number(p.walletBalance) <= 0) ? "critical" : "warning", message: `Low API balance: ${low.map((p) => `${p.name} ₹${Number(p.walletBalance)}`).join(", ")} — top up with the vendor` } : null,
  });

  // 3. Partner (API user) callbacks that gave up after all retries.
  const hourAgo = new Date(now - 3600_000);
  const failedCallbacks = await prisma.partnerCallback.count({ where: { status: "FAILED", createdAt: { gte: new Date(now - 24 * 3600_000) } } });
  out.push({
    key: "partner-callbacks",
    label: "API user callbacks",
    detail: `${failedCallbacks} failed (last 24 h)`,
    problem: failedCallbacks > 0 ? { level: "warning", message: `${failedCallbacks} partner callback(s) failed after all retries (last 24 h) — see API Users` } : null,
  });

  // 4. SMS gateway failing (OTP logins break).
  const [smsFailed, smsTotal] = await Promise.all([
    prisma.smsLog.count({ where: { status: "FAILED", createdAt: { gte: hourAgo } } }),
    prisma.smsLog.count({ where: { createdAt: { gte: hourAgo } } }),
  ]);
  const smsBad = smsFailed >= num("ALERT_SMS_FAILURES", 5) && smsFailed / Math.max(1, smsTotal) > 0.5;
  out.push({
    key: "sms",
    label: "SMS gateway",
    detail: `${smsFailed} of ${smsTotal} failed in the last hour`,
    problem: smsBad ? { level: "critical", message: `SMS failing: ${smsFailed} of ${smsTotal} in the last hour — OTP logins are affected` } : null,
  });

  // 5. Backups (written by the backup container).
  const last = await prisma.systemSetting.findUnique({ where: { key: "lastBackupAt" } });
  const maxH = num("ALERT_BACKUP_HOURS", 26);
  const ageH = last ? (now - new Date(last.value).getTime()) / 3600_000 : null;
  const expectBackups = process.env.NODE_ENV === "production" || process.env.NODE_ENV === "staging";
  out.push({
    key: "backup",
    label: "Backups",
    detail: last ? `last backup ${ageH!.toFixed(1)} h ago (${last.value})` : "no backup recorded yet",
    problem:
      ageH !== null && ageH > maxH
        ? { level: "critical", message: `Last backup was ${ageH.toFixed(0)} hours ago — check the backup container` }
        : ageH === null && expectBackups
          ? { level: "warning", message: "No backup has been recorded yet — check the backup container" }
          : null,
  });

  // 6. Disk space where uploads live (also the server's main disk in the default setup).
  try {
    const dir = path.resolve(process.env.UPLOAD_DIR || "uploads");
    const st = fs.statfsSync(fs.existsSync(dir) ? dir : process.cwd());
    const freePct = (st.bavail / st.blocks) * 100;
    const minPct = num("ALERT_DISK_FREE_PERCENT", 10);
    out.push({
      key: "disk",
      label: "Disk space",
      detail: `${freePct.toFixed(0)}% free`,
      problem: freePct < minPct ? { level: freePct < minPct / 2 ? "critical" : "warning", message: `Disk almost full: ${freePct.toFixed(0)}% free` } : null,
    });
  } catch {
    // statfs not available — skip
  }

  // 7. Background jobs keep renewing their leases (status poller, callbacks).
  const stale = await prisma.jobLease.findMany({ where: { name: { in: ["status-poller", "partner-callbacks"] }, expiresAt: { lt: new Date(now - 5 * 60_000) } } });
  out.push({
    key: "jobs",
    label: "Background jobs",
    detail: stale.length ? `not running: ${stale.map((j) => j.name).join(", ")}` : "running",
    problem: stale.length ? { level: "critical", message: `Background job(s) stopped: ${stale.map((j) => j.name).join(", ")}` } : null,
  });

  // 8. Withdrawals waiting for approval or stuck at the payout vendor.
  const [waiting, stuckPayouts] = await Promise.all([
    prisma.payout.count({ where: { status: "REQUESTED", createdAt: { lt: new Date(now - 60 * 60_000) } } }),
    prisma.payout.count({ where: { status: "PROCESSING", createdAt: { lt: new Date(now - 6 * 3600_000) } } }),
  ]);
  out.push({
    key: "payouts",
    label: "Withdrawals (payouts)",
    detail: `${waiting} waiting > 1 h for approval, ${stuckPayouts} processing > 6 h`,
    problem:
      stuckPayouts > 0
        ? { level: "critical", message: `${stuckPayouts} withdrawal(s) stuck at the payout vendor for over 6 hours — check Payouts` }
        : waiting > 0
          ? { level: "warning", message: `${waiting} withdrawal request(s) waiting for approval for over an hour` }
          : null,
  });

  // 9. Server errors (500s) in the last 15 minutes.
  const lastErr = await prisma.systemSetting.findUnique({ where: { key: "lastServerErrorAt" } });
  const recentErr = lastErr && now - new Date(lastErr.value).getTime() < 15 * 60_000;
  const errState = await prisma.alertState.findUnique({ where: { key: "server-errors" } });
  out.push({
    key: "server-errors",
    label: "Server errors",
    detail: lastErr ? `last at ${lastErr.value}` : "none recorded",
    problem: recentErr ? { level: "warning", message: errState?.message || "Server errors in the last 15 minutes" } : null,
  });

  return out;
}

export async function monitorTick() {
  for (const c of await runChecks()) await setAlert(c.key, c.problem);
}

/** Called by the error handler on every 500: alert at once, remembered for the monitor. */
let lastReport = 0;
export function reportServerError(path: string, error: string) {
  if (Date.now() - lastReport < 60_000) return;
  lastReport = Date.now();
  const message = `Server error on ${path}: ${error.split("\n")[0].slice(0, 200)}`;
  void prisma.systemSetting
    .upsert({ where: { key: "lastServerErrorAt" }, update: { value: new Date().toISOString() }, create: { key: "lastServerErrorAt", value: new Date().toISOString() } })
    .then(() => setAlert("server-errors", { level: "warning", message }))
    .catch(() => null);
}
