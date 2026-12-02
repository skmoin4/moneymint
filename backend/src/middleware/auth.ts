import { Request, Response, NextFunction } from "express";
import { verifyToken, JwtPayload } from "../utils/jwt";
import { prisma } from "../config/prisma";
import { requiredRoles } from "../services/twoFactor";
import { isSessionRevoked } from "../services/sessions";

declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload;
    }
  }
}

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Missing or invalid Authorization header" });
  }

  const token = header.slice("Bearer ".length);
  let payload: JwtPayload;
  try {
    payload = verifyToken(token);
  } catch (e) {
    // TOKEN_EXPIRED tells the client to call /auth/refresh and retry.
    const expired = (e as Error)?.name === "TokenExpiredError";
    return res.status(401).json(expired ? { error: "Access token expired", code: "TOKEN_EXPIRED" } : { error: "Invalid or expired token", code: "INVALID_TOKEN" });
  }

  // tokenVersion lets "Logout All Devices" invalidate every previously issued JWT at once,
  // even though JWTs are otherwise stateless.
  const [user, sessionRevoked] = await Promise.all([
    prisma.user.findUnique({
      where: { id: payload.userId },
      select: { tokenVersion: true, status: true, role: true, totpEnabled: true },
    }),
    // A session signed out from "Active sessions" (or by logout) stops working at once.
    payload.sid ? isSessionRevoked(payload.sid) : Promise.resolve(false),
  ]);
  if (!user || user.tokenVersion !== payload.tokenVersion || sessionRevoked) {
    return res.status(401).json({ error: "Session expired. Please log in again.", code: "SESSION_EXPIRED" });
  }
  // Suspending/deactivating an account takes effect immediately, even for live sessions.
  if (user.status !== "ACTIVE") {
    return res.status(403).json({ error: `Your account is ${user.status.toLowerCase()}. Contact your distributor.` });
  }

  // The admin made two-factor login mandatory for this role: until it is set up, only the
  // setup endpoints (and reading one's own profile / logging out) work.
  if (!user.totpEnabled && (await requiredRoles()).includes(user.role)) {
    const path = req.originalUrl.split("?")[0];
    if (!SETUP_PATHS.has(path)) {
      return res.status(403).json({ error: "Set up two-factor login to continue.", code: "TWO_FACTOR_SETUP_REQUIRED" });
    }
  }

  // The role comes from the database, not the token, so a role change applies at once.
  req.user = { ...payload, role: user.role };
  next();
}

const SETUP_PATHS = new Set(["/auth/me", "/auth/2fa/status", "/auth/2fa/setup", "/auth/2fa/enable", "/auth/logout-all"]);

export function authorize(...allowedRoles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    next();
  };
}
