/**
 * Checks the configuration before the server starts. On a live server
 * (NODE_ENV=production) a missing secret or a test-only switch stops the start with a clear
 * message instead of running unsafely. NODE_ENV=staging (the test server) needs the same
 * secrets but may use test switches (mock payments, fixed OTP).
 */
export function validateEnv(env: NodeJS.ProcessEnv = process.env) {
  const mode = env.NODE_ENV ?? "development";
  if (mode !== "production" && mode !== "staging") return { mode, warnings: [] as string[] };
  const errors: string[] = [];
  const warnings: string[] = [];
  const need = (k: string, why: string) => !env[k]?.trim() && errors.push(`${k} is required (${why})`);

  need("DATABASE_URL", "PostgreSQL connection");
  need("DATA_ENCRYPTION_KEY", "encrypts Aadhaar numbers and KYC files — keep a copy");
  need("CORS_ORIGIN", "the panel's https:// origin");
  need("PUBLIC_API_URL", "the API's public https:// URL, used in vendor callback URLs");
  if ((env.JWT_SECRET ?? "").length < 32) errors.push("JWT_SECRET must be at least 32 characters (use: openssl rand -hex 32)");
  if (env.PUBLIC_API_URL && !env.PUBLIC_API_URL.startsWith("https://")) errors.push("PUBLIC_API_URL must start with https://");
  if (env.CORS_ORIGIN && env.CORS_ORIGIN.split(",").some((o) => !o.trim().startsWith("https://"))) errors.push("CORS_ORIGIN must list https:// origins only");
  if (env.ALLOW_PRIVATE_CALLBACKS === "true") errors.push("ALLOW_PRIVATE_CALLBACKS must be off (it disables the SSRF guard)");
  if (!env.TRUST_PROXY) warnings.push("TRUST_PROXY is not set — behind Caddy/a load balancer set it to 1, or IP checks see the proxy's IP");
  if (env.RATE_LIMIT_STORE === "memory") warnings.push("RATE_LIMIT_STORE=memory: rate limits are per process");

  if (mode === "production") {
    if (env.ENABLE_MOCK_PAYMENTS === "true") errors.push("ENABLE_MOCK_PAYMENTS must be off on a live server (it credits wallets without real money)");
    if (env.DEV_FIXED_OTP) errors.push("DEV_FIXED_OTP must be empty on a live server");
    if (!env.RAZORPAY_KEY_ID) warnings.push("Razorpay keys not set — online wallet top-up is off");
  }
  if (errors.length) {
    throw new Error(`Configuration problems (${mode}):\n  - ${errors.join("\n  - ")}`);
  }
  return { mode, warnings };
}

export const isLiveServer = () => process.env.NODE_ENV === "production";
