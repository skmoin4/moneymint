import crypto from "crypto";
import type { Request, Response, NextFunction } from "express";

/**
 * One JSON line per request (time, id, method, path, status, ms, ip) for the server logs.
 * The query string is left out on purpose — callback URLs and the partner API can carry
 * tokens there. Every response gets an X-Request-Id to match a user's report to the log.
 * LOG_REQUESTS=false turns it off.
 */
export function requestLog(req: Request, res: Response, next: NextFunction) {
  const id = (req.headers["x-request-id"] as string | undefined)?.slice(0, 64) || crypto.randomUUID();
  res.locals.requestId = id;
  res.setHeader("X-Request-Id", id);
  if (process.env.LOG_REQUESTS === "false" || req.path.startsWith("/health")) return next();
  const started = process.hrtime.bigint();
  res.on("finish", () => {
    const line = {
      t: new Date().toISOString(),
      id,
      method: req.method,
      path: req.originalUrl.split("?")[0],
      status: res.statusCode,
      ms: Number((process.hrtime.bigint() - started) / 1_000_000n),
      ip: req.ip,
      user: req.user?.userId,
    };
    (res.statusCode >= 500 ? console.error : console.log)(JSON.stringify(line));
  });
  next();
}
