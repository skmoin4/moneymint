# MoneyMint — progress log

Newest first. One entry per piece of work: what was built, decisions, how it was tested,
and what the owner must do. Update together with "Current status" in `CLAUDE.md`.

---

## 2026-12-02 — Step E: vendor identity hidden from non-admins

- Found: retailers' recharge/status/history replies, managers' transaction lists and complaint details carried
  the vendor's name/code, its raw reply, our reference with it, the routing rule and **the platform's vendor
  margin**; dashboards/reports had vendor-wise stats; exports had vendor and margin columns.
- `middleware/redactVendor.ts` (app-wide): for every logged-in non-admin, JSON responses lose `apiProvider`,
  `apiProviderId`, `apiResponse`, `vendorRefId`, `vendorRef`, `vendorCommission`, `vendorMargin`,
  `routingRuleId` wherever they appear — new endpoints can't leak them by accident. Operator ref stays.
- `/recharge/provider-stats` admin-only; managers' and retailers' CSV exports without vendor columns; the
  vendor filter is admin-only.
- Panel: "api" column, vendor details and the raw vendor reply shown to the admin only; retailer history shows
  operator, status, operator ref and message; Reports "API-wise" tab and the dashboard API table admin-only.
- Tests: new hardening test (retailer, distributor, MD see no vendor field anywhere; admin still does), backend
  87/87, contract 58/58, e2e walkthrough 22/22, panel walk of every page for all four roles without errors.
  Guide updated (who-sees-what table).

## 2026-12-02 — Step D: panel user guide (Hinglish)

- `docs/PANEL_GUIDE.md` — guide for the owner and staff, by role: login & 2FA & active sessions, who can do
  what (table), admin daily work (dashboard, pendings — never fail a pending on a guess, complaints), building
  the network, KYC review, commission packs (differential example, slabs, surcharge, TDS), money (transfer,
  balance requests, top-up, payouts), adding a vendor in 4 steps (Add API → API Parsing Setting → Provider API
  Setting → API Routing), transactions/refund/reports, integrations table, System Health/Security/Settings,
  distributor/MD and retailer sections, daily/weekly checklist, FAQ. 21 screenshots in `docs/guide/`.
- Shareable page built from it (`docs/guide-page/build.py` + `template.html`; screenshots published beside it).
- Found while writing it and fixed: the panel's **Recharge** page listed every operator (AEPS, DMT, bills) —
  now only prepaid/postpaid/DTH/FASTag/OTT, with the number label per type (Subscriber ID, Vehicle number);
  the panel's Recharge, Bill Payment and Money Transfer now send a `clientRef` (same details again after a lost
  reply → the original transaction, never a second payment). Checked in the browser.

## 2026-12-02 — Step C: load test (capacity of one server)

- **Script** `backend/scripts/load-test.mjs` (setup in its header): fresh DB, 200 retailers under 10
  distributors and one MD, commission packs, an HTTP vendor answering in 300 ms (95% success), virtual
  retailers doing recharges + balance/history reads at rising concurrency; reports recharges/second,
  p50/p95/p99, errors, API and DB CPU; checks ledger = wallets and no duplicates.
- **Findings and fixes** (same 4-core machine for app, DB and load generator):
  - Start: one API process peaked at **~35 recharges/s**; under heavy load 4 settlements failed with
    "unable to start a transaction" (DB pool busy) after the vendor had already said SUCCESS → stuck PENDING.
    Fix: settlement retries transient DB errors (P2028/P2034 — safe, the PENDING → final claim applies once)
    and waits up to 10 s for a connection (`MONEY_TX`); `DB_POOL_SIZE` setting.
  - CPU profile: ~45% of API CPU is Prisma's per-query work (69 SQL statements per recharge); app logic ~5%.
    Added **cluster mode** (`API_WORKERS=N` processes sharing the port; crashed workers restart; SIGTERM
    lets in-flight recharges finish — tested). Jobs/rate limits were already multi-process safe.
  - With 3 workers it still stalled at ~43/s: 55 of 60 DB connections were **waiting on one row** — the
    vendor's float balance, locked from early in each settlement until commit; next the Master
    Distributor's wallet (every recharge in its network credits it). Settlement now works out commission
    first and does the contended writes **last**: commission credits (user → upline), then the vendor
    float, right before commit (same lock order everywhere).
  - Result: 1 worker **~42–48/s**; 3 workers **~60–73/s (~4,000/min)**; with a slow 2-second vendor
    and 300 concurrent users ~60/s, no errors. Every run: ledger = wallets, no duplicates, nothing stuck.
  - Admin self-fund, wallet transfers and vendor float top-ups may now be up to ₹100 crore (the ₹1 crore
    cap from the review is for services).
- Sizing (DEPLOYMENT.md §1): 2 vCPU + `API_WORKERS=1` to start (~2,500 recharges/min peak); 4 vCPU +
  `API_WORKERS=2–3` when busy. Beyond ~70/s: batch commission crediting (code change) or a separate DB server.
- Tests: backend 86/86, e2e walkthrough 22/22.

## 2026-12-02 — Step B: refresh tokens (stay logged in safely)

- Login (password, OTP, 2FA step, first-admin register) now returns `token` (access JWT, default 30 min,
  `JWT_EXPIRES_IN`), `refreshToken` and `expiresIn`. `POST /auth/refresh` swaps the refresh token for new
  tokens; each refresh replaces it (rotation). `services/sessions.ts`, table `RefreshToken` (only SHA-256
  stored; one family per device; 30 days after last use, 90 days max — `REFRESH_TOKEN_DAYS`/`REFRESH_MAX_DAYS`).
- Safety: two refreshes at once → one wins, the other gets `409 REFRESH_TOKEN_ROTATED` (session survives);
  an old refresh token used again later (a copy) revokes the whole session everywhere and logs
  `SESSION_REUSE_DETECTED`. Expired access tokens answer `401 TOKEN_EXPIRED`; ended sessions
  `401 SESSION_EXPIRED`. Logout, sign-out from another device, log out of all devices, password change/reset,
  2FA reset and suspension end sessions; a signed-out device's access token stops at once (`sid` claim
  checked per request). Old tokens without `sid` keep working until they expire.
- New: `POST /auth/logout {refreshToken}` (no access token needed), `GET /auth/sessions`,
  `DELETE /auth/sessions/:id`; `X-Device-Name` header names a session; password change returns new tokens.
- Panel: silent refresh in `api/client.ts` (one refresh for all parallel requests, handles another tab
  rotating first), logout ends the server session, "Active sessions" on Login Security (sign out a device,
  log out of all devices), "session ended" notice on the login page.
- Reference app (`app/`): `ApiClient` refreshes on `TOKEN_EXPIRED` (single flight) and saves both tokens;
  logout calls `/auth/logout`. `flutter analyze` clean, 6 Dart tests (2 new for refresh).
- Docs for the app developer: openapi.yaml (new endpoints + fields), APP_INTEGRATION.md section 4 + error
  table + release checklist, Postman (saves refreshToken). Contract test 58/58 (refresh, 409 race, sessions,
  sign-out, logout).
- Tested: `tests/sessions.test.ts` (8), browser run with 15-second access tokens (dashboard kept working after
  expiry with a single refresh call; signed-out device went to the login page).

## 2026-12-02 — Pre-launch check (A): end-to-end walkthrough + security review

- **Walkthrough script** `backend/scripts/e2e-walkthrough.mjs` (setup in its header): on a fresh database it
  drives the whole platform through the public API — admin → MD → distributor → retailers, commission
  packs, money down the chain, KYC, an HTTP recharge vendor (success, failure, pending → callback
  success/failure, pending → admin status check, pending → background poller), admin refund with
  commission reversal, BBPS, DMT with penny-drop, AEPS with a fingerprint PID, payouts with approval,
  Razorpay checkout + webhooks (stand-in), balance request, complaint, partner API with signed callback,
  reports per role, network isolation, suspension. Ledger = wallets checked after every step: **23/23**.
- **Bugs found and fixed:**
  - **Double refund:** the same SUCCESS transaction refunded six times when the refund was sent six
    times at once (double click / two admins). Refund now claims SUCCESS → REFUNDED atomically first.
  - **Sub-paisa amounts:** ₹0.005 / ₹10.555 were accepted and rounded differently in wallet and ledger
    (4 paise mismatch); ₹0.001 became a ₹0 recharge; huge amounts gave a 500. All amounts now must be
    > 0, ≤ ₹1 crore (lower per service) and have at most 2 decimals (`utils/money.ts`), else 400.
  - **Managers could settle by hand:** a distributor/MD could mark its network's pending transactions
    failed (refund) or refund successful ones — fraud risk. Manual action / bulk action / resolve are now
    ADMIN only; managers still view and use "Check status" (panel hides the buttons for them).
  - **Message logs leak:** distributors/MDs saw every WhatsApp/email log on the platform; now only their
    own network's. WhatsApp logs mask OTPs with a live provider (like SMS).
  - **Login limits:** per-IP limit counted successful logins too (thousands of retailers share one
    mobile-carrier IP) → now only failures count (30 / 15 min per IP); each account locks for 15 min after
    10 wrong passwords (OTP login still works); OTP sends limited per number (5) and per IP (30) per
    15 min; unknown numbers take as long as real ones (no account discovery by timing). General API
    limit raised to 300 requests / user / minute (busy admin panel).
  - Auth reads the role from the database on every request (not the token); JWT algorithm pinned.
- **Checked and fine:** every route's role guard (probe of all GET routes per role), cross-user access to
  KYC files, remitters/beneficiaries, payout accounts, complaints, transactions, callbacks (all 403/404);
  20 parallel recharges with balance for 2 → 2 accepted; same clientRef ×10 → one transaction; parallel
  payouts beyond balance refused; parallel balance-request approvals → one credit; CSV formula injection
  escaped; password change/reset ends other sessions; CORS/helmet; production config checks.
- **Panel walk:** every menu page for admin / MD / distributor / retailer (106 pages): no console errors,
  no failed API calls.
- Tests: backend 78/78 (new `tests/hardening.test.ts`), app contract 50/50, panel build + lint clean.

## 2026-12-02 — Step 8: remaining gaps (downline users, penny-drop, payouts, AEPS device, WhatsApp/email)

- **8a Users list:** `GET /users?scope=downline` — everyone below the caller (admin: all users), filters
  (role, status, under-a-parent, search), paging, "Under" column and drill-down in the panel; KYC/2FA
  status per row. Old direct-children shape still returned without `page`.
- **8b Penny-drop:** `IntegrationConfig` table + generic vendor-as-data module (`services/integrations/`),
  Admin → Integrations page. Bank verification (fee per check, refunded when the vendor gives no
  answer; ledger `BANK_VERIFICATION`) for DMT beneficiaries (verify on add or later; optional
  "transfer only to verified accounts"; invalid accounts always blocked) and payout accounts.
- **8c Payouts:** users add up to 3 own bank accounts (penny-drop + name compared with KYC), withdraw
  with PIN + clientRef; amount + fee debited at once (`PAYOUT`, `PAYOUT_FEE`); approval rules (all /
  above an amount / none; name mismatch always needs approval), daily limit; vendor transfer, webhook
  and 60-second status job; admin Payouts page (approve, reject = refund, check status, mark
  success/failed). Same money rules: atomic claims, unknown replies stay PROCESSING, never re-sent.
- **8d AEPS:** web AEPS page talks to the fingerprint device's RD service (ports 11100–11120, CAPTURE
  with the admin's PidOptions), sends the encrypted PID to the AEPS switch configured as data
  (withdrawal / balance / mini statement / status), per-retailer outlet id, receipt + print. Cash
  withdrawal success credits the retailer's wallet + commission (vendor float credited too); refunds
  and status checks handle AEPS. `scripts/fake-rdservice.mjs` stands in for a device.
- **8e WhatsApp + email:** WhatsApp through any HTTP provider (Meta Cloud API, Gupshup…): message type →
  approved template, SMS variables in order (`{var1}`…, `{params_meta}` for the Cloud API), broadcasts,
  optional automatic copies of chosen SMS types; email through any SMTP service (nodemailer), broadcast
  + optional copy of every notification; test send + logs for both. Template placeholders with digits
  (`{var1}`) now work in all vendor templates.
- Tests: backend 72/72 (new: users, bankverify, payouts, aeps, messaging — the email test runs a real
  local SMTP server with login), app contract test 50/50, panel screenshots of each new page, ledger
  invariant equal.
- Owner to do: vendor accounts for each (`LAUNCH_CHECKLIST.md` — every line now says what is built and
  what to bring); fingerprint devices + RD service for AEPS retailers.

## 2026-12-02 — Step 7: production-ready (deploy, backups, monitoring, test server)

- **7a Packaging:** `backend/Dockerfile` (compiled JS, non-root, health check), `deploy/Dockerfile.web`
  (panel build + Caddy), `deploy/Caddyfile` (automatic Let's Encrypt HTTPS, HSTS, CSP, HTTP→HTTPS),
  `deploy/docker-compose.yml` (Postgres not exposed, migrate-then-start, API, web, backup).
  `config/env.ts` stops a live server with missing/weak secrets or test switches; MOCK vendors never
  answer in live mode (they would "succeed" without a real recharge); JSON request logs with
  X-Request-Id; `/health/live`; graceful shutdown. Added `POST /auth/password/change` (+ panel form)
  and `scripts/setup.js` (operators, 23 circles, payment modes, first admin with a one-time password).
- **7b Backups:** nightly `pg_dump` + KYC files + manifest, encrypted with `age` to a public key (the
  server can't decrypt), 14-day retention, optional off-site copy via rclone, `restore.sh` verifies
  counts, money totals and ledger = wallets. Tested: restore into a fresh DB and the documented drill
  on the staging stack; wrong key refused; app logs in on the restored DB.
- **7c Monitoring:** checks every 5 min (one server): stuck pendings, low vendor float, failed partner
  callbacks, SMS failures, backup age, disk, background jobs, server errors → Telegram / webhook
  alerts (once, hourly repeat, "resolved"); Admin → System Health page with test alert.
- **7d Storage:** `STORAGE_DRIVER=s3` (S3 / R2 / Spaces / MinIO), still encrypted by the app;
  copy script for existing files. Tested against an S3 stand-in (moto).
- **7e:** `deploy/deploy.sh` (pull, backup, build, migrate, restart, health wait),
  `APP_MODE=staging` + `deploy/staging-data.sh` for the Flutter developer's test server,
  `DEPLOYMENT.md` (India-region server, DNS, setup, updates/rollback, restore drill, alerts,
  test server, security checklist).
- Ran the whole stack in Docker here (live and staging modes) over HTTPS: browser login, password
  change, no CSP errors; config refusal; graceful restart; staging test data + fixed OTP; app
  contract test over HTTPS 49/0. Backend tests 39/39 (+ S3 test).
- Owner to do: buy/choose the two servers (India) and domain, then we deploy together
  (`LAUNCH_CHECKLIST.md` → Hosting).

## 2026-12-02 — Step 6e: security hardening + automated tests

- Two-factor login (authenticator app, TOTP): setup with QR, 10 one-time recovery codes (hashed),
  second login step for password and OTP logins (5 min, 5 tries, single use, no code reuse),
  turn off (password + code), new recovery codes, admin policy "required for roles" (users of
  those roles can only open the setup page until done; admin can't require it without own 2FA),
  admin reset for a lost phone (ends sessions). Panel: Login Security page, code step on the
  login page, "2FA · reset" on the Users list. OTP verify now consumes the OTP atomically.
- Panel role guards: menu + roles moved to `components/menu.ts`; `RoleGuard` blocks pages a role
  can't see (incl. API-user-only pages) and sends "2FA required" users to setup.
- Multi-server safety: rate-limit counters in PostgreSQL (`RateLimitHit`, limits via env);
  background jobs (status poller, partner callbacks, new cleanup job) run under a DB lease
  (`JobLease`) so only one server runs each; partner callbacks use `safeFetch` — the IP is
  checked when connecting (closes the DNS-rebinding gap) and redirects are not followed (a
  redirect could have pointed into our network).
- `createApp()` split out of `index.ts`; backend test suite with node:test (`npm test`, separate
  `moneymint_test` DB, in-process fake vendor): 32 tests — settlement, refunds, commission chain,
  vendor margin, debit-then-check, parallel balance, clientRef idempotency, callback/status/admin
  races, forged callback, failover, routing, RBAC, sessions, KYC block, SSRF, 2FA, lease, rate-limit
  store, TOTP RFC vector, Aadhaar checksum, encryption. GitHub Actions CI runs it + admin build.
- Bugs found by the tests and fixed: (1) repeated requests with the same clientRef could deadlock
  with the first request's settlement and return 500 — the debit transaction now inserts the
  transaction row before locking the wallet, and DB-only work retries on write conflicts (P2034);
  (2) a vendor URL on a port fetch refuses ("bad port") left the transaction PENDING instead of
  failing over — now treated as not delivered.
- Dependencies: npm audit fix (backend 15 → only `effect` in the Prisma CLI, admin 0); Prisma
  packages aligned at 7.10.1; undici 7 for safeFetch.
- App spec: login may return `twoFactorRequired`; `POST /auth/login/2fa`; new user fields; guide
  updated; Postman regenerated (64). Contract test 50/50; ledger invariant held.
- Owner to do: turn on 2FA for admin accounts and then require it (see `LAUNCH_CHECKLIST.md`).

## 2026-12-02 — Step 6d: Custom API Routing

- Before: every operator had one fixed API 1→5 order; no way to send by amount, circle, user or time.
- Rules (`RoutingRule`, admin page **API → API Routing**): conditions operator (or operator type),
  circle, amount range, exact amounts, one user, source (app/web/API), time window in IST
  (can cross midnight); action = up to 5 APIs in order, "only these" or followed by the normal
  list. Lowest priority number wins; disabled rules ignored; usage counter + last used.
- Safety: a rule only uses a vendor that is mapped (active) to the operator — that mapping
  holds the vendor's operator code and margin, so commission/float stay correct; saving an
  operator rule with an unmapped vendor is refused; a generic rule whose vendors can't serve
  the operator is skipped. Failover rules unchanged; "only these" fails + refunds rather than
  sending elsewhere. Operator/circle deletion removes their rules (no silent widening).
- Circle detection: number series (Operator Series page) now has a circle; `/operators/detect`
  returns `circle` (additive app API change; spec + Postman updated). Transactions store
  `routingRuleId` + `circleCode`; the admin transaction response modal shows "Route: rule …".
- "Test routing" panel: which rule matches, vendor order, why each rule did/didn't match.
- Tested (36 API checks): default chain, range, exact list beating range by priority, circle
  rule, user rule, disabled rule, non-exclusive fallback when the routed API is off, exclusive
  → FAILED with nothing sent and wallet refunded, unmapped vendor refused/skipped, time window
  (02:30 vs 12:00 IST), source=API, validation, counters; browser run (create rule, test
  routing, series circle). Contract test 50/50; ledger invariant held.
- Owner to do: load real number series with circles before relying on circle rules (see
  `LAUNCH_CHECKLIST.md` → Routing data).

## 2026-12-02 — Step 6c: KYC (documents, Aadhaar protection, eKYC)

- Before: Aadhaar/PAN stored as typed and returned in full; no documents; a manager saw only
  direct children's requests (admin missed most); nothing required KYC; AEPS kept the
  customer's full Aadhaar in the transaction.
- Aadhaar: validated with the Verhoeff checksum; stored AES-256-GCM encrypted
  (`DATA_ENCRYPTION_KEY`, dev fallback from JWT_SECRET) + last 4 + keyed hash for duplicate
  search; shown only as `XXXX XXXX 1234`. Old rows encrypted by a startup backfill. AEPS
  identifiers/responses masked (migration masks old ones).
- Documents: PAN, Aadhaar front/back, photo (required), shop photo, bank proof; multipart upload,
  5 MB, type detected from content, encrypted on disk (`UPLOAD_DIR`), served only to owner/admin,
  admin views logged.
- Review: admin only (managers: their whole downline, read-only, no documents); queue with
  counts/search; detail with eKYC results, name-match %, duplicate Aadhaar/PAN on other accounts,
  history; atomic approve/reject; on reject the admin ticks documents to re-upload, the rest are
  carried over; notification + push `KYC`. Form prefilled after rejection.
- eKYC vendor interface (`services/kyc/ekyc.ts`): PAN verification + Aadhaar OTP, OFF / MOCK /
  HTTP-configured (like the SMS gateway), optional auto-approve (valid PAN, Aadhaar OTP, names ≥ 60%,
  no duplicates). `scripts/fake-ekyc.mjs` for testing.
- Setting "Approved KYC required for services" → recharge/bills/DMT/AEPS return 403 `KYC_REQUIRED`.
- Panel: "My KYC" (MD/Distributor/Retailer), "KYC Requests" + "eKYC Settings". App spec: KYC
  endpoints rewritten, 403 on payments; guide section 10a; Postman regenerated by the new
  `backend/scripts/gen-postman.mjs` (63 requests); contract test 50/50.
- Tested (~80 API checks): bad file types/size, replace draft, encrypted on disk, access rules,
  missing documents, checksum/age/pincode, two parallel submissions → one, nothing readable in the
  DB row, reject with carry-over, approve-vs-reject race → one, duplicate PAN/Aadhaar flagged,
  enforcement on/off (wallet untouched when blocked), MOCK + HTTP vendor (wrong key, invalid PAN,
  OTP attempts, auto-approve, duplicate blocks auto-approve), legacy backfill; browser run of the
  whole flow (upload → OTP → submit → admin review → reject → user resubmits). Ledger invariant held.
- Owner to do: choose an eKYC vendor (Surepass/Signzy/Karza/IDfy/Cashfree), set
  `DATA_ENCRYPTION_KEY` on the server and keep a copy — see `LAUNCH_CHECKLIST.md`.

## 2026-12-01 — Step 6b: real SMS gateway (DLT) + push notifications (FCM)

- Before: `sendSms()` was a simulator (random 5% failures), OTPs were "sent" even when nothing
  went out, push tokens were stored but nothing was ever pushed.
- SMS: one entry point `sendSms(phone, purpose, vars)`. Gateway configured in the admin panel
  as data (URL, GET/POST, JSON/form body, headers, mobile format, success/message-id/error
  fields; placeholders incl. DLT `{templateid}`, `{entityid}`, `{vars}`/`{var1}`…) — works with
  MSG91/Fast2SMS/Kaleyra-style APIs without code. Test mode = log only. 8 templates
  (3 OTPs, transaction success/failed, wallet top-up, balance request approved, announcement)
  with editable text, DLT template ID, provider template ID, on/off; unknown placeholders
  rejected, OTP texts must keep `{otp}`. Logs: status, provider message id, HTTP status, error;
  OTP masked in logs with a live gateway. API key write-only.
- OTP endpoints: if the gateway fails → `502` and the OTP is discarded (user can retry at once,
  no fake "sent"). App spec updated (502 on 3 endpoints), guide has the push `data.type` table.
- Push: FCM HTTP v1 via service-account JWT (`FCM_SERVICE_ACCOUNT` file/JSON/base64), token
  cached; sent for transaction results (not API-user txns), top-ups, balance-request approval,
  complaint updates, broadcast notifications; unregistered tokens deleted; `PushLog`.
- Admin page **SMS & Push** (Admin menu, ADMIN only): gateway form + request preview + test
  SMS, templates table/editor, SMS logs with filters, push status/test/recent pushes.
- Test stand-in `backend/scripts/fake-messaging.mjs` (fake SMS provider + fake FCM OAuth/send,
  verifies the JWT signature, `dead-` tokens → UNREGISTERED).
- Tested (31 API checks + flows): mock/live OTP, DLT ids + entity + sender reaching the provider,
  OTP from the SMS verifies, masked log, wrong key → 502 + OTP deleted, unreachable gateway,
  disabled template → SKIPPED, GET/`{vars}` preview, retailer gets 403; push SENT/PARTIAL/
  NO_DEVICE, dead token removed; recharge → SMS + push, top-up → push + SMS, balance request
  approval → push + SMS; panel screenshots (no console errors); contract test 50/50; ledger
  invariant held.
- Owner to do: DLT registration (entity ID, sender ID, each template), SMS provider account,
  Firebase project + service-account key — details in `LAUNCH_CHECKLIST.md` → Communications.

## 2026-12-01 — Step 6a: complaints workflow + remaining reports

- Owner decision: build the complete system first; the Flutter developer gets everything last.
  Step 6 split into 6a–6e (see CLAUDE.md).
- Complaints were broken: staff saw only their **direct** children's tickets (the admin never saw
  a retailer-under-distributor's complaint), one remark field, no notification to the user.
  Now: ticket numbers, category, priority (pending transaction → HIGH), assignee, message thread
  with internal notes, one open ticket per transaction, admin sees all / managers their whole
  downline, search by ticket #/mobile/name/subject/txn, 24 h overdue highlight, user reply reopens
  a resolved ticket, closed tickets locked, in-app notification on every reply/status change.
  New Complaints page (support queue + ticket modal with linked transaction; "My complaints").
- Reports (`/reports`): Account Summary (opening/credits/debits/closing + mismatch check),
  Activation, Distributor Primary, Cashback; Reports page got the tabs. Profit report was wrong
  (volume − commission − rent) → vendor margin + surcharge − chain payouts − cashback − referral − rent.
- App spec: `GET /complaints/{id}`, `POST /complaints/{id}/messages`, new Complaint fields;
  contract test 50/50; Postman regenerated.
- Tested via API: scope (admin + MD see a distributor's retailer's ticket), duplicates, foreign
  transaction, internal notes hidden from users, assign rules, reopen/close, notifications,
  account summary difference 0, out-of-scope report refused. Ledger invariant held.

## 2026-11-26 — Handover package for the Flutter developer — done

- `docs/app-api/APP_INTEGRATION.md`: conventions (money as decimal strings, headers, errors
  table — only 401 logs out), app start (version gate), OTP/password login, PIN, recharge
  with PENDING handling, bills, DMT, wallet + Razorpay code, QR, balance requests, other
  screens, not-yet-available features, release checklist.
- `docs/app-api/openapi.yaml`: 56 operations with operationIds (lint-clean with Redocly);
  `MoneyMint-App.postman_collection.json` generated from it (token auto-saved after login,
  `X-Client-Source: APP` added automatically).
- `backend/scripts/contract-test.mjs` (`npm run test:contract`): calls the app endpoints and
  validates responses against the spec — 47/47 pass.
- Found while documenting and fixed: app payments had no idempotency → optional `clientRef` on
  `/recharge`, `/bbps/pay`, `/dmt/transfer` (repeat → original transaction, 200 `duplicate`);
  test servers had no way to get an OTP → `DEV_FIXED_OTP` (ignored when NODE_ENV=production).
  Reference app now sends clientRef.
- Tested: 3 concurrent bill payments with one clientRef → 1 transaction; fixed OTP login.

## 2026-11-26 — Handover package (in progress): missing app APIs + PIN hardening

- New app APIs: `GET /app/config` (public: min/latest app version, update URL, maintenance
  message, support contacts — set from admin Settings), `POST/DELETE /app/devices` (FCM tokens,
  `DeviceToken` table; sending pushes still needs Firebase credentials), `PATCH /auth/me`
  (email). `GET /auth/me` now also returns `email` and `kycStatus`.
- PIN fixes found while documenting: a wrong PIN returned 401 (clients treat 401 as "logged
  out") → now 400 `PIN_INCORRECT`; 5 wrong PINs lock PIN actions for 15 min (423 `PIN_LOCKED`);
  changing/disabling an existing PIN needs the current PIN; forgot PIN = `POST /auth/pin/reset-request`
  + `POST /auth/pin/reset {otp,newPin}`. PIN errors carry a `code`. Reference app PIN screen updated.
- Tested: config/devices/profile endpoints; full PIN flow (required, 4 wrong → lock on 5th,
  lock blocks correct PIN, session stays valid, OTP reset, change with current PIN, disable).
- Remaining for the package: OpenAPI spec, Postman collection, integration guide.

## 2026-11-25 — Session notes set up; app ownership decided

- Owner: a separate Flutter developer will build the mobile app; we provide APIs and handle
  everything else. `app/` stays in the repo as a reference/starter for that developer.
- Added `CLAUDE.md` (session hand-off) and this log. Moved the test stand-ins out of the
  scratchpad into the repo: `backend/scripts/fake-razorpay.mjs`, `backend/scripts/demo-data.mjs`.
- Next agreed: API handover package for the Flutter developer, then Step 6, then Step 7.

## 2026-11-25 — Step 5: Flutter reference app (`app/`) — partial

- Flutter 3.47.9 (downloaded to `/opt/flutter`; not persistent). Packages: http, provider,
  flutter_secure_storage, razorpay_flutter.
- Screens: OTP login (+ password), home (balance, news, services, recent), recharge with
  operator auto-detect + plans sheet + PIN, result screen polling PENDING, bill payment,
  DMT, history (filters, complaint), wallet (Razorpay on Android/iOS, test-mode pay with the
  mock gateway, UPI QR, statement), profile (commission, balance request, complaints, PIN,
  logout all devices), notifications.
- `API_URL` via `--dart-define`; `FORCE_SEMANTICS=true` makes the web build testable with Playwright.
- Backend seed now adds sample plans (JIO/AIRTEL/VI/BSNL) and number series (dev only).
- Tested: `flutter analyze` clean, 4 unit tests pass, web build runs; OTP login verified in
  the browser. Not done: full end-to-end UI run, Android APK (needs Android SDK).
- Testing tip: in Flutter web, wait ~400 ms after focusing a field before typing, or the first
  character is lost.

## 2026-11-25 — Step 4: Partner API for API users (B2B)

- `/api/v1` (GET or POST): balance, operators, recharge, bill fetch/pay, status. Auth = API token
  (`X-Api-Token`, stored as SHA-256 hash, shown once) **and** whitelisted server IP. 300 req/min per token.
- `client_ref` unique per user (DB constraint) → retries/concurrent duplicates return the original
  transaction (`duplicate: true`).
- Outcome callbacks (SUCCESS/FAILED/REFUNDED) queued in the settlement transaction, HMAC-signed
  (`X-MoneyMint-Signature`, POST JSON or GET), retried after 1/5/15/60/180 min, re-sendable.
  SSRF guard on callback URLs (`ALLOW_PRIVATE_CALLBACKS=true` for local tests only).
- Panel: API Users (admin), API Token & Callback, API Document (auto-filled base URL, samples).
  Login returns `user.apiEnabled` (menus shown only to API users). Dashboard: API Outlet Main.
- `TRUST_PROXY` env needed behind a load balancer, or the IP whitelist sees the proxy IP.
- Tested end to end with a local partner server: auth failures, success/failed/pending→success,
  duplicate and 5 concurrent same client_ref (1 transaction), signed callbacks, retry after a
  500 then resend, SSRF blocks (localhost, 10.x, 169.254.169.254, ::1). Ledger invariant held.

## 2026-11-25 — Step 3: Wallet load

- Gateway abstraction (`services/payments/`): Razorpay (orders, checkout signature + payment
  lookup, raw-body signed webhooks payment.captured / payment.failed / qr_code.credited) and a
  dev mock. Online top-up disabled unless Razorpay keys or `ENABLE_MOCK_PAYMENTS=true`.
- Per-user multi-use UPI QR with auto-credit. Method-wise charges (`gatewayCharges` JSON setting),
  `qrChargePercent`, `topupMin`/`topupMax`; charge is a separate GATEWAY_CHARGE ledger line.
- Balance requests: one UTR per pending/approved request; deposit account/mode/date; atomic
  approval; **the approving distributor's wallet is now debited** (before, balance was created
  from nothing); root admin approval creates money. Managers own bank accounts (`ownerId`).
- Admin "Main Payment Summary" (Gateway / Static QR / Bank & Direct) + charge settings; "Add Money" page.
- Tested against the fake Razorpay: UPI ₹500 (verify then webhook — credited once), card ₹1000
  (−1.8% = ₹982), forged signatures rejected, amount mismatch flagged not credited, QR ₹250
  (−0.5%), duplicate webhooks ignored; balance requests (dup UTR, approver debit, insufficient
  balance, root approval). Ledger invariant held.
- Owner to do: Razorpay account (needs company + GST), enable QR Codes, set
  `RAZORPAY_KEY_ID/SECRET/WEBHOOK_SECRET`, add webhook URL `/wallet/add-money/webhook`.

## 2026-11-25 — Step 2: Commission chain

- Differential model: user earns own pack rate; each Distributor/MD earns own rate − best rate
  below (never negative); platform keeps vendor margin + surcharge − payouts.
- Slabs per operator with amount ranges, COMMISSION or SURCHARGE, % or flat; overlap rejected;
  bulk set by operator type; clone pack. TDS setting `commissionTdsPercent`. Payouts in `CommissionPayout`.
- Vendor margin per operator↔API mapping; vendor float debited amount − margin. Refund reverses chain.
- Panel: Commission Packs, Commission Distribution report (with platform net margin), My Commission,
  vendor margin column, commission breakdown in the Action dialog.
- Tested: Jio ₹300 → retailer ₹6 (₹5.70 after 5% TDS), distributor ₹1.50, MD ₹0.90, vendor float
  −₹290.40; refund fully reversed; DMT ₹2000 → ₹20 surcharge, distributor ₹4, MD ₹2, platform ₹14.
- Owner to do: confirm TDS rate and GST treatment of surcharge with a CA.

## 2026-11-25 — Step 1: Vendor-ready recharge engine + security

- Vendors configurable without code (MOCK or HTTP: URL/body templates, reply field paths, status
  words, status-check URL, callback params, per-operator vendor codes) — "API Parsing Setting".
- Replies SUCCESS/FAILED/PENDING; PENDING settled by vendor callback (`/callback/provider/:code?token=`),
  background status poller, admin "Check Status", or app polling `/recharge/status/:id`.
- Failover only when the vendor never got the request; optional `failoverOnFailure`; atomic settlement.
- Call logs per transaction/provider (credentials masked). AEPS refund/float bugs fixed.
- Security: mock-pay gated by `ENABLE_MOCK_PAYMENTS`; no default webhook secret; JWT_SECRET required;
  suspended/inactive users blocked (login + live sessions) with status control in Users page;
  strict rate limit only on login/OTP routes; provider keys never returned.
- Tested with `scripts/fake-vendor.ts`: all five outcome paths, poller auto-settle, 5 parallel status
  checks settle once, forged callback rejected.

## 2026-11-25 — Admin panel redesign + Transaction History / Pendings

- Classic portal look (dark sidebar, teal actions, News ticker, dense status-tinted tables) across
  all pages; Dashboard, Transaction History (full filters, S/F/P/R totals, bulk action, send to API,
  CSV), Pendings (auto-refresh), Provider API Setting.
- Backend: `/admin/transactions` (+ export, action, bulk, send-to-api), refund of SUCCESS
  transactions, `Transaction.source`, provider keys removed from transaction/operator responses.

## Before this session

- Initial backend (wallet/ledger engine, recharge/BBPS/DMT/AEPS, OTP login, cashback, referrals),
  admin panel and `LAUNCH_CHECKLIST.md` were already in the repo (commit f4b3afb).
