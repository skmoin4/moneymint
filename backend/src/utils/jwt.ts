import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.JWT_SECRET as string;
if (!JWT_SECRET || JWT_SECRET.length < 16) {
  // Refuse to start rather than sign tokens with an empty or trivially guessable key.
  throw new Error("JWT_SECRET must be set (at least 16 characters)");
}
/** Access-token lifetime: "30m" (default), "2h", "1d" or seconds. Clients renew it with /auth/refresh. */
function ttlSeconds(v: string | undefined) {
  const m = /^(\d+)\s*([smhd]?)$/.exec((v ?? "").trim());
  if (!m) return 30 * 60;
  return Number(m[1]) * { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2] as "" | "s" | "m" | "h" | "d"];
}
export const ACCESS_TOKEN_SECONDS = ttlSeconds(process.env.JWT_EXPIRES_IN);

export interface JwtPayload {
  userId: string;
  role: string;
  tokenVersion: number;
  /** Session (refresh-token family) the token belongs to; absent on tokens from before sessions. */
  sid?: string;
}

export function signToken(payload: JwtPayload): string {
  return jwt.sign(payload, JWT_SECRET, { algorithm: "HS256", expiresIn: ACCESS_TOKEN_SECONDS });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] }) as JwtPayload;
}
