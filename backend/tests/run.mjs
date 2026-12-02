/**
 * Backend test suite runner:  npm test
 *
 * Uses a separate database (TEST_DATABASE_URL, default .../moneymint_test — created if
 * missing, migrated, and emptied before every test file). Never point it at real data.
 * Starts the API in-process on :4901 and a fake recharge vendor on :4902.
 */
import { spawnSync } from "child_process";
import pg from "pg";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const url = process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/moneymint_test";
const dbName = new URL(url).pathname.slice(1);
if (!/test/i.test(dbName)) {
  console.error(`Refusing to run: test database name must contain "test" (got "${dbName}")`);
  process.exit(1);
}

const admin = new pg.Client({ connectionString: url.replace(/\/[^/?]+(\?|$)/, "/postgres$1") });
await admin.connect();
const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
if (!exists.rowCount) await admin.query(`CREATE DATABASE "${dbName}"`);
await admin.end();

const env = {
  ...process.env,
  DATABASE_URL: url,
  NODE_ENV: "test",
  JWT_SECRET: "test-jwt-secret-0123456789",
  DATA_ENCRYPTION_KEY: "11".repeat(32),
  PUBLIC_API_URL: "http://127.0.0.1:4901",
  AUTH_RATE_LIMIT: "100000",
  API_RATE_LIMIT: "100000",
  TXN_RATE_LIMIT: "100000",
  OTP_SEND_LIMIT: "100000",
  OTP_SEND_IP_LIMIT: "100000",
  ALLOW_PRIVATE_CALLBACKS: "false",
  UPLOAD_DIR: path.join(here, ".uploads"),
  ENABLE_MOCK_PAYMENTS: "true",
};
const migrate = spawnSync("npx", ["prisma", "migrate", "deploy"], { cwd: path.join(here, ".."), env, stdio: "pipe", encoding: "utf8" });
if (migrate.status !== 0) {
  console.error(migrate.stdout, migrate.stderr);
  process.exit(1);
}

const files = (process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(here).filter((f) => f.endsWith(".test.ts")).sort().map((f) => path.join(here, f)));
const r = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=1", "--test-reporter=spec", ...files], { cwd: path.join(here, ".."), env, stdio: "inherit" });
process.exit(r.status ?? 1);
