# MoneyMint — notes for every session

Read this first. It is the hand-off between sessions: what the project is, how to run it,
the rules that keep money correct, and where the work stands. **Keep it current**: after
finishing any piece of work, update "Current status" below and add an entry to
`docs/PROGRESS.md`, in the same commit as the work.

## The project

B2B recharge / fintech platform for India, built to match the feature level of portals
like AP Money (feature parity only — never copy their name, logo or branding).
Hierarchy: **Admin → Master Distributor → Distributor → Retailer**, plus **API users**
(B2B partners calling our API). Services: mobile/DTH/FASTag/OTT recharge, BBPS bill
payment, DMT money transfer, AEPS. Wallet per user; every rupee movement is in a ledger.

- `backend/` — Node + Express 5 + TypeScript, Prisma 7 (driver adapter `@prisma/adapter-pg`), PostgreSQL.
- `admin/` — React 19 + Vite + Tailwind 4 admin/web panel (all roles log in here).
- `app/` — Flutter reference app (see "Mobile app" below).
- `backend/API.md` — API reference (all endpoints). `LAUNCH_CHECKLIST.md` — vendors/licences still needed.
- `deploy/` + `DEPLOYMENT.md` — Docker production stack, backups, deploy script, test server.
- `docs/PROGRESS.md` — dated log of everything built, decisions, and test results.
- `docs/PANEL_GUIDE.md` — Hinglish user guide for the owner/staff; update it (and its screenshots) when a
  panel page changes.

## Working with the owner

- The owner writes in Hinglish; reply in Hinglish (Roman script), short and plain.
- They work **step by step**: propose the next step, wait for "shuru karo", then build,
  test end to end, commit, push, and report in plain words (what changed, what was tested,
  what they must do).
- Develop on the session's assigned branch (so far `claude/compassionate-planck-nmcm1n`);
  commit and push when a step is done. No pull requests unless asked.

## Running locally

```bash
service postgresql start          # the container's Postgres stops when idle — restart it
cd backend && npm ci
cp .env.example .env              # then set DATABASE_URL, JWT_SECRET (16+ chars), ENABLE_MOCK_PAYMENTS=true
npx prisma migrate deploy && npx tsx prisma/seed.ts
npx tsx src/index.ts              # API on :4000 (no watch; restart after backend edits)
node scripts/demo-data.mjs        # optional: demo users + transactions on a fresh DB
cd ../admin && npm ci && echo "VITE_API_URL=http://localhost:4000" > .env.local && npx vite   # panel on :5173
```

Local DB used so far: `postgresql://postgres:postgres@localhost:5432/moneymint`
(`ALTER USER postgres PASSWORD 'postgres'; CREATE DATABASE moneymint;`).
Demo logins (only after `demo-data.mjs`): admin `9000000001`/`admin123`, MD `9000000002`,
Distributor `9000000003`, retailers `9000000011`–`14`, all `pass1234`.

Checks before committing: `cd backend && npx tsc --noEmit && npm test` (+ `npm run test:contract` if an app API changed); `cd admin && npx tsc -b && npx oxlint && npx vite build`
(oxlint has 2 known pre-existing warnings). Before a release / after money-flow changes also run
`backend/scripts/e2e-walkthrough.mjs` on a fresh database (setup in its header); for performance
changes `backend/scripts/load-test.mjs` (compiled build, fresh DB).

Gotchas:
- Rate limits: failed logins 30 / 15 min per IP, 10 wrong passwords lock an account for 15 min (counted from
  `ActivityLog` LOGIN_FAILED), OTP sends 5 per number / 30 per IP per 15 min, API 300 / user / min. Counters are in
  the `RateLimitHit` table, so a restart doesn't reset them: `DELETE FROM "RateLimitHit"` (+ delete recent
  LOGIN_FAILED rows) or start with `AUTH_RATE_LIMIT=1000 API_RATE_LIMIT=100000` while testing.
- Two-factor login: if an admin has 2FA on in the local DB, login needs a code (secret only in the
  `totpSecret` column, encrypted) — reset with `UPDATE "User" SET "totpEnabled"=false, "totpSecret"=NULL`.
- CORS: `CORS_ORIGIN` in `backend/.env` must list the panel origin (`http://localhost:5173`; use `localhost`, not `127.0.0.1`).
- OTPs/SMS are not sent anywhere yet — read them from the `SmsLog` table.
- Playwright + Chromium are preinstalled for UI checks (screenshots of the panel).

## Database & migrations

- Schema: `backend/prisma/schema.prisma`. The generated client is **committed** in
  `backend/src/generated/prisma` — run `npx prisma generate` after every schema change.
- `prisma migrate dev` is interactive and fails here. Create migrations like this:
  ```bash
  D=prisma/migrations/$(date +%Y%m%d%H%M%S)_name && mkdir -p $D
  npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script > $D/migration.sql
  npx prisma migrate deploy && npx prisma generate
  ```
  Read the SQL before applying. Never edit an applied migration.

## Rules that keep money correct (do not break)

1. Every wallet balance change writes a `LedgerEntry` in the same DB transaction. Invariant:
   `SELECT (SELECT sum(CASE WHEN type='CREDIT' THEN amount ELSE -amount END) FROM "LedgerEntry"), (SELECT sum(balance) FROM "Wallet");`
   — the two numbers must be equal. Check it after any money-related change.
2. Debit-then-check: decrement the wallet, then throw if the balance went negative (rolls back).
   Amounts from requests use `moneyAmount()` (`utils/money.ts`): > 0, at most 2 decimals — never rounded.
3. Settlement claims a transaction atomically (`updateMany where status='PENDING'`), so a
   provider reply, vendor callback, status check and admin action can never settle twice.
   Same pattern for refunds (SUCCESS → REFUNDED), payouts, payment orders and balance-request
   approval. Settling/refunding by hand is ADMIN only. Inside settlement, writes to shared rows
   (upline commission wallets, the vendor float) go LAST (`applySuccessRewardsDeferred().finish`) —
   they serialise every settlement in a network; keep new shared-row writes there too.
4. A vendor that may have received a request never gets it re-sent elsewhere: failover only
   on `ProviderDownError` (provably not delivered); timeouts/unknown replies stay PENDING.
5. Refunds reverse everything from the ledger (commission chain, cashback, referral, vendor float).
6. Money credited from outside (gateway, QR) only after the gateway confirms (signed webhook,
   or checkout signature + payment lookup) — never because a client says it paid.
7. Vendor `apiKey`/`apiSecret` never leave the server: embed providers with
   `PROVIDER_PUBLIC_SELECT` / `PROVIDER_ADMIN_SELECT` (`src/utils/providerSelect.ts`).
8. Partner callbacks are queued inside the settlement transaction (`enqueuePartnerCallback`).
9. User-supplied URLs our server fetches go through `assertPublicHttpUrl` (SSRF guard).
10. Which vendor handled a transaction (and its raw reply, refs, margin) is admin-only:
    `middleware/redactVendor.ts` strips those keys from every non-admin JSON response. Don't rename
    them to dodge it, and keep vendor names out of CSV exports / messages that non-admins get.

## Key code map (backend/src)

- `services/transactionEngine.ts` — recharge/BBPS/DMT pipeline: debit (+surcharge), route
  (`services/routing.ts`: custom rules, else API 1→5), dispatch, `applyProviderResult`, `settleTransaction`, refunds, status checks, send-to-API.
- `services/providerClient.ts` + `providerConfig.ts` — vendor integration: MOCK simulator or HTTP
  vendor described by config ("API Parsing Setting"); call logs in `ProviderCallLog`.
- `routes/providerCallback.ts` — vendor callbacks; `services/statusPoller.ts` — auto status checks.
- `services/commission.ts` — differential commission chain, slabs, vendor margin, TDS.
- `services/payments/` — gateway interface, Razorpay, mock, top-up settlement.
- `services/sms.ts` (`sendSms(phone, purpose, vars)` — the only way to send SMS), `services/push.ts`
  (`pushToUser`), `services/notify.ts` (in-app notification + push), `routes/messaging.ts` (admin).
- `services/crypto.ts` (encrypt personal data, `DATA_ENCRYPTION_KEY`), `services/storage.ts` (private
  encrypted files), `services/kyc/` (identity checks, eKYC vendor, `assertKycAllowed`), `routes/kyc.ts`.
- `routes/partnerApi.ts` (`/api/v1`), `routes/apiAccess.ts`, `services/partnerCallbacks.ts` — API users.
- `routes/adminTransactions.ts` — Transaction History / Pendings (filters, bulk action, send to API).
- `services/integrations/` (`http.ts` `callVendor` + `config.ts` `loadIntegration`) — any vendor as data;
  `routes/integrations.ts` (`/admin/integrations/:kind`). Users: `bankVerify.ts` (penny-drop), `payouts.ts`
  + `routes/payouts.ts`, `aepsService.ts` + `routes/aeps.ts`, `whatsappService.ts`, `emailService.ts` (SMTP),
  `walletOps.ts` (`debitWallet`/`creditWallet`/`chargeFee` with ledger).
- `services/sessions.ts` — login sessions: `issueSession` (every login path returns token + refreshToken),
  `refreshSession` (rotation, reuse detection), revoke/list; `middleware/auth.ts` checks the `sid` per request.
- `app.ts` (`createApp()`, used by `index.ts` and the tests); `services/twoFactor.ts` + `totp.ts` (2FA);
  `services/jobLock.ts` (`startExclusiveJob` — use it for any new background job); `middleware/rateLimitStore.ts`;
  `utils/safeFetch.ts` (fetch user-supplied URLs); `utils/dbRetry.ts` (retry DB-only work on P2034).
- Tests: `backend/tests/` (`npm test`; `helpers.ts` seeds users/vendors and runs a fake HTTP vendor;
  `S3_TEST_ENDPOINT=...` enables the S3 storage test).
- Ops: `config/env.ts` (start-up checks), `middleware/requestLog.ts`, `services/monitor.ts` + `alerts.ts`
  (new checks go in `runChecks`), `routes/systemHealth.ts`, `scripts/setup.ts` (base data + first admin),
  `scripts/copyUploadsToS3.ts`.
- Test stand-ins: `scripts/fake-vendor.ts` (recharge vendor), `scripts/fake-razorpay.mjs`,
  `scripts/fake-messaging.mjs` (SMS provider + FCM), `scripts/fake-ekyc.mjs` (eKYC vendor),
  `scripts/fake-rdservice.mjs` (fingerprint device RD service) — setup
  in their header comments. `scripts/gen-postman.mjs` regenerates the Postman collection.

Admin panel: theme tokens in `admin/src/index.css`; shared UI in `admin/src/components/ui`;
sidebar menu + page roles in `admin/src/components/menu.ts` (used by `Layout` and `RoleGuard` — a new
page needs its menu entry/roles there); transaction table/modals in
`admin/src/components/txn`.

## Mobile app

A separate Flutter developer will build the production app against our APIs. `app/` is a
working Flutter reference/starter (OTP login, recharge with plans, pending polling, bills,
DMT, wallet with Razorpay + UPI QR, history, profile) — kept on the owner's go-ahead as an
example for that developer. Our job: give that developer complete API docs and keep the APIs
stable. Flutter SDK is not preinstalled in the container (last time: 3.47.9 extracted to
`/opt/flutter`, run with `export PATH=/opt/flutter/bin:$PATH`).

## Current status (update this)

Done (steps 1–4, plus admin redesign):
- Admin panel redesigned in classic portal style; Dashboard, Transaction History, Pendings,
  Provider API Setting, API Parsing Setting, Commission, Payment Summary, API Users pages.
- Step 1 — vendor-ready recharge engine (configurable HTTP vendors, PENDING/callback/status check, logs) + security fixes.
- Step 2 — commission chain (MD/Distributor/Retailer), surcharge, vendor margin, TDS, reports.
- Step 3 — wallet load: Razorpay checkout + webhooks, per-user UPI QR, balance requests fixed.
- Step 4 — partner API for API users (token + IP, idempotent client_ref, signed callbacks, docs page).
- Handover package for the external Flutter developer: `docs/app-api/` (guide, OpenAPI spec
  contract-tested against the server, Postman); new app APIs (`/app/config`, `/app/devices`,
  `PATCH /auth/me`), `clientRef` idempotency on app payments, PIN lockout/reset, `DEV_FIXED_OTP`.
- Step 6a — complaints as support tickets (ticket #, thread, internal notes, assign, priority,
  admin sees all / managers their downline, user notifications) and reports (Account Summary,
  Activation, Distributor Primary, Cashback; Profit now uses vendor margin − payouts).
- Step 6b — real SMS + push: admin **SMS & Push** page (`/messaging`): any HTTP SMS provider
  configured as data (Test mode = log only), editable DLT templates per purpose with DLT IDs,
  preview/test send, SMS logs (OTP masked with a live gateway); FCM HTTP v1 push
  (`FCM_SERVICE_ACCOUNT`) for transactions, top-ups, balance requests, complaints, broadcasts.
- Step 6c — KYC: document upload (encrypted on disk), Aadhaar encrypted + masked (never returned),
  Verhoeff check, admin-only review (managers read-only, downline scope) with duplicate
  Aadhaar/PAN warnings and partial re-upload on reject, optional "KYC required for services"
  (`403 KYC_REQUIRED`), eKYC vendor interface (PAN check + Aadhaar OTP; OFF/MOCK/HTTP, auto-approve);
  "My KYC" page for MD/Distributor/Retailer; AEPS no longer stores the customer's Aadhaar.
- Step 6d — Custom API Routing (`/api-routing`, `services/routing.ts`): rules by operator/type,
  circle (number series now has a circle), amount range / exact amounts, user, source, IST time
  window → ordered vendors, "only these" or then the normal list; preview/test tool; hit
  counters; transactions record `routingRuleId` + `circleCode`.
- Step 6e — security + tests: TOTP two-factor login (recovery codes, per-role requirement,
  admin reset; panel Login Security page + login step), panel role guards (`components/menu.ts`
  + `RoleGuard`), rate-limit counters in PostgreSQL, background jobs behind a DB lease (one
  server at a time), partner callbacks via `safeFetch` (IP checked at connect, no redirects),
  backend test suite (`npm test`, 32 tests) + GitHub CI, npm audit fixes. The tests found and
  fixed a deadlock on repeated clientRef requests (debit now inserts the transaction first).
- Step 7 — production-ready (not yet hosted — needs the owner's server + domain): Docker images +
  `deploy/docker-compose.yml` (Postgres, migrate, API, Caddy auto-HTTPS + panel, backup), live-config
  validation, graceful shutdown, JSON logs, encrypted nightly backups with a verified restore,
  monitoring + Telegram/webhook alerts (System Health page), optional S3 storage for KYC files,
  `deploy/deploy.sh`, test-server mode (`APP_MODE=staging` + `deploy/staging-data.sh`), DEPLOYMENT.md.
- Step 8 — remaining gaps: Users list = whole downline (filters, paging); Admin → **Integrations**
  (vendors as data: bank verification/penny-drop, payouts, AEPS switch, WhatsApp, email SMTP);
  penny-drop for DMT beneficiaries + payout accounts; Withdraw to Bank + admin Payouts page;
  AEPS page with fingerprint device (RD service); real WhatsApp/email sending (72 backend tests).
- Pre-launch check (A) — `scripts/e2e-walkthrough.mjs` (whole platform through the API on a fresh DB,
  23/23) + security review: fixed double refund (atomic claim), sub-paisa amounts (`utils/money.ts`),
  manual settlement now admin-only, managers' message logs scoped, login/OTP limits (failures-only per IP,
  per-account lock, per-number OTP limit); `tests/hardening.test.ts` (78 backend tests).
- Step B — refresh tokens: 30-min access JWT + rotating refresh token (`services/sessions.ts`, `RefreshToken`),
  `/auth/refresh`, `/auth/logout`, `/auth/sessions` (reuse of an old refresh token revokes the session), panel
  silent refresh + Active sessions, reference app refresh, app docs/spec/contract test (58).
- Step C — load test (`scripts/load-test.mjs`): settlement retries transient DB errors, cluster mode
  (`API_WORKERS`), contended writes (commission credits, vendor float) moved to the end of settlement:
  ~35 → ~70 recharges/s on 4 cores; server sizing in DEPLOYMENT.md §1.
- Step D — `docs/PANEL_GUIDE.md` (Hinglish user guide by role, screenshots in `docs/guide/`, shareable page via
  `docs/guide-page/build.py`); panel Recharge shows only recharge operators; panel payments send `clientRef`.
- Step E — vendor identity hidden from MD/Distributor/Retailer: central redaction of vendor fields,
  provider-stats admin-only, no vendor columns in managers' exports, panel columns/popups adjusted.
- Step 5 — `app/` Flutter reference app (analyze clean, unit tests pass; end-to-end UI run and
  APK build were not finished — the owner then decided an external developer builds the app).

Next (agreed order — owner, 2026-12-01: finish the whole system first; the Flutter developer
gets everything at the very end):
1. Step 6, in parts (build, test, commit each part):
   - 6a complaints workflow + remaining reports — DONE.
   - 6b real SMS (configurable gateway, DLT templates) + push notification sending (FCM) — DONE.
   - 6c KYC: Aadhaar masking, document upload/storage, eKYC vendor interface — DONE.
   - 6d Custom API Routing (amount / circle rules choosing the vendor) — DONE.
   - 6e security + automated tests (admin 2FA, frontend role guards, backend test suite,
     multi-instance safety for rate limits / background jobs) — DONE.
2. Step 7 — production: hosting, backups, monitoring, deployment, test server — DONE in code;
   the owner provides the servers/domains (LAUNCH_CHECKLIST.md → Hosting), then we deploy.
3. Last — hand the Flutter developer `docs/app-api/` + test server. **Whenever an app-facing
   API changes, update `openapi.yaml` (+ `node scripts/gen-postman.mjs`) and run
   `cd backend && npm run test:contract` (needs demo data + backend on :4000).**

Known limitations / open items:
- Nothing is connected to a real vendor, gateway or SMS provider yet (see `LAUNCH_CHECKLIST.md`);
  SMS gateway runs in Test mode until the owner finishes DLT registration; push needs a Firebase key.
- KYC files default to local disk (`UPLOAD_DIR`, in backups); set `STORAGE_DRIVER=s3` before running
  several API servers. `DATA_ENCRYPTION_KEY` must be set (and backed up) on a live server.
- Building the Docker images inside this cloud container needs the agent proxy's CA (the Alpine
  package mirror is blocked here, so the backup image can't be built here as-is) — on a real server
  `docker compose build` works without changes.
- Every integration (bank verify, payouts, AEPS, WhatsApp, email, SMS, eKYC) is OFF/Test until the owner
  brings the vendor account; AEPS retailers need a registered fingerprint device + RD service.
