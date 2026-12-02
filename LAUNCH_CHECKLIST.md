# MoneyMint Launch Checklist

External vendors, licences, and third-party APIs MoneyMint needs before it can move
real money — as opposed to code we still need to write ourselves. Everything else in
this repo (wallet engine, recharge/BBPS/DMT/AEPS flows, OTP login, cashback,
referrals, admin panel) is our own code and is done.

This file is meant to be updated over time — when a vendor account is opened, an
agreement is signed, or an API key lands, mark the item done and add a dated line to
the Status Log at the bottom.

**Status:** ⬜ not started · 🟡 in progress · ✅ done

---

## Business & regulatory

Comes first on purpose — every vendor below this line will ask for these before
they'll even open a conversation.

- ⬜ **Registered company + GST** — *Launch-blocking*
  Every API vendor on this page requires a registered business entity to sign an
  agreement, not an individual account. Prerequisite to everything else here.

- ⬜ **Business Correspondent (BC) agreement** — *Launch-blocking* — Partner bank / NBFC
  AEPS and DMT are legally bank-led services in India — MoneyMint operates as a BC
  under a partner bank/NBFC's licence. Every AEPS/DMT vendor checks for this
  agreement before onboarding.

- ⬜ **PMLA / AML compliance registration** — *Launch-blocking*
  Mandatory reporting obligation for any entity moving customer money through AEPS
  or DMT, independent of which vendor ends up handling the transfers.

## Telecom & bill payment providers

Replace `mockProviderService.ts` — the engine (failover, wallet depletion, retries,
commission) was built against this exact interface, so swapping in a real vendor is
a config change, not a rebuild.

- ⬜ **Recharge API aggregator** — *Launch-blocking* — Robotics Exchange, Reloadly, PaySprint, RC1
  Mobile prepaid, DTH — the core product.
  **Credentials needed:** API Key/Token, Member ID or Partner ID (most vendors require
  this alongside the key), and often a static outbound IP to whitelist with them.
  **Where it goes:** no code change needed any more. Add the vendor on the APIs page
  (API key/secret), then fill in its request URL, reply fields, status-check URL and
  callback params on **API Parsing Setting** from the vendor's API document, give the
  vendor the callback URL shown there, set each operator's vendor code, and switch the
  API to "Live vendor API". Test with "Preview request" / "Test a sample reply" first.

- ⬜ **BBPS partner (BBPOU-affiliated)** — *Launch-blocking* — Setu, Cashfree BBPS, PaySprint, in.mobiswitch
  NPCI's Bharat Bill Payment System can't be reached directly — has to go through an
  already-licensed Bharat Connect Operating Unit.

- ⬜ **AEPS switch provider** — *Launch-blocking* — PaySprint, Fingpay, Spice Money infra
  Needs to already be NPCI-empaneled for Aadhaar-enabled payment services.
  **Code is ready** (2026-12-02): Admin → Integrations → AEPS (withdrawal / balance /
  mini statement / status calls from the switch's API docs), outlet id per retailer
  (Users → AEPS outlet), automatic status checks, wallet credit + commission on success.
  **Owner to do:** switch account + API docs, onboard each retailer's outlet there.

- ⬜ **DMT provider** — *Launch-blocking* — PaySprint, Decentro, Cashfree
  Handles the actual IMPS/NEFT rails that move money into a beneficiary's bank
  account.

## Biometric hardware

- 🟡 **RD Service / fingerprint devices** — *Launch-blocking for AEPS* — Mantra MFS100/110, Morpho/IDEMIA, Startek, SecuGen
  **Web panel is ready** (2026-12-02): the AEPS page finds the device's RD service on the
  retailer's computer (ports 11100–11120) and captures the encrypted fingerprint (PID).
  **Owner/retailer to do:** buy a registered (L0/L1) device + yearly RD service, install the
  maker's RD driver. The Flutter app needs the Android RD service app of the same device
  (intent `in.gov.uidai.rdservice.fp.CAPTURE`) — documented for the app developer.

## Identity & KYC

**Built (Step 6c, 2026-12-02):** document upload (PAN, Aadhaar front/back, photo, shop,
bank proof — encrypted on disk), Aadhaar stored encrypted and shown masked, admin review
queue with duplicate-Aadhaar/PAN warnings, optional "KYC required for services", and an
eKYC vendor interface (PAN check + Aadhaar OTP, configured in the panel, optional
auto-approve). What is left is the vendor account:

- ⬜ **Aadhaar eKYC + PAN verification vendor** — *Launch-blocking* — Surepass, Signzy, Karza, IDfy, Cashfree Verification
  Via a UIDAI-authorised KYC User Agency. **Owner to do:** sign up, get the API key, and
  fill Users → KYC Requests → eKYC Settings (Live — HTTP) from the vendor's API docs;
  "Test PAN verification" there confirms it works. Until then KYC is reviewed manually.

- ⬜ **`DATA_ENCRYPTION_KEY`** — *Launch-blocking* — generate once (`openssl rand -hex 32`),
  set on the server and **keep a safe copy**: without it, stored Aadhaar numbers and KYC
  documents cannot be decrypted (also needed to restore backups).

- ⬜ **Penny-drop / bank account verification** — *Launch-blocking* — Decentro, Cashfree, Razorpay
  Confirms a DMT beneficiary's account number matches the name given, before money
  moves. Without it, a typo sends money to a stranger.
  **Code is ready** (2026-12-02): Admin → Integrations → Bank account verification (fee per
  check, "money transfer only to verified accounts"), used for DMT beneficiaries and payout
  accounts. **Owner to do:** vendor account + API key, fill the form, use "Check".

- 🟡 **Document storage** — *Needed to scale* — AWS S3, Cloudflare R2, GCS
  KYC files are stored encrypted on the server's disk (`UPLOAD_DIR`). Fine for one
  server — the nightly backup includes it. With several servers set `STORAGE_DRIVER=s3`
  (built in Step 7d) and copy old files with `copyUploadsToS3`.

## Hosting (Step 7 — ready to deploy, see DEPLOYMENT.md)

- ⬜ **Server in India** — DigitalOcean Bangalore / AWS Mumbai (2 vCPU, 4 GB, 80 GB SSD to
  start), plus a small second one for the test server. RBI: payment data must stay in India.
- ⬜ **Domain + DNS** — `panel.` and `api.` (and `-test`) A records → server IPs. HTTPS
  certificates are automatic (Caddy / Let's Encrypt).
- ⬜ **Secrets** — `deploy/.env` from `deploy/.env.example`; keep `DATA_ENCRYPTION_KEY` and the
  backup private key (`age-keygen`, made on your own computer) safely OFF the server.
- ⬜ **Off-site backup bucket** (Cloudflare R2 / DO Spaces / S3) for `RCLONE_*`; do the restore drill.
- ⬜ **Telegram alerts** (`ALERT_TELEGRAM_*`) + a free uptime monitor on `https://api.<domain>/health`.

## Security before launch

- ⬜ **Turn on two-factor login for every admin account** (panel → Login Security), save the
  recovery codes somewhere safe, then tick "Admin" under "Require two-factor login" (and
  Master Distributor / Distributor if wanted). Built in Step 6e.
- ⬜ **Run the end-to-end walkthrough on the test server before launch** —
  `backend/scripts/e2e-walkthrough.mjs` (setup in its header; needs a fresh database). Last run
  2026-12-02: 23/23, ledger = wallets.
- ⬜ **Run the test suite on every change** — `cd backend && npm test` (separate
  `moneymint_test` database); GitHub runs it automatically (`.github/workflows/ci.yml`).
- 🟡 **Known dependency warning** — `npm audit` reports a ReDoS in `effect`, used only by the
  Prisma command-line tool (migrations), not by the running server; fixed when Prisma updates it.

## Routing data

- ⬜ **Number series with circles** — *Needed for circle-wise routing* — the panel's
  Operator Series page now takes a circle per prefix (Step 6d). Load the real series
  (operator + circle per 4–5 digit prefix, from the vendor or a published list) before using
  circle rules in API Routing; ported numbers keep their old series, so a vendor "operator
  lookup / MNP" API is more accurate if the vendor offers one.

## Payments & money movement

- 🟡 **Payment gateway for wallet top-up + UPI QR** — *Needed to scale* — Razorpay (built), Cashfree Payments, PayU
  **Built (2026-11-25):** full Razorpay integration — orders, checkout verify, signed
  webhooks, per-user multi-use UPI QR with auto-credit, method-wise charges. Needs only
  the account: set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, add the
  webhook URL `https://<api>/wallet/add-money/webhook` (events payment.captured,
  payment.failed, qr_code.credited) and enable QR Codes on the account. Notes below are
  from before this was built.
  Backend integration point is built and tested (order creation, signature-verified
  webhook, idempotent crediting) against a mock gateway — see `paymentGateway.ts` /
  `mockPaymentGatewayService.ts`. What's left is entirely on the vendor side: open a
  Razorpay/Cashfree/PayU account (needs the company registration + GST above), then
  swap the mock's `createMockOrder`/webhook secret for the real SDK — no rebuild.
  **Credentials needed (Razorpay, as the reference case):** Key ID, Key Secret, and a
  separate Webhook Secret (set when the webhook URL is registered in their dashboard —
  this is what `verifySignature()` checks against, distinct from the API secret).
  Cashfree/PayU use the same three-piece shape under different names (App ID + Secret
  Key + Webhook Secret; Merchant Key + Salt for PayU). **Where it goes:** `.env` as
  `PAYMENT_WEBHOOK_SECRET` (already wired) plus new vars for the Key ID/Secret, read
  from `mockPaymentGatewayService.ts` once that file's `createMockOrder` is replaced
  with a real SDK call.

- ⬜ **Payout API** — *Needed to scale* — RazorpayX Payouts, Cashfree Payouts, Decentro
  Sends wallet balance (earnings) to a user's own bank account.
  **Code is ready** (2026-12-02): Withdraw to Bank page for users, Payouts page for the admin
  (approve / reject / check status / mark), fee, limits, approval rules, KYC + account name
  checks, webhook + automatic status checks. **Owner to do:** payout account (needs a funded
  current account), fill Admin → Integrations → Payouts, give the vendor the webhook URL.

## Communications

All senders are built and logged (`SmsLog` / `WhatsappLog` / `EmailLog`); each runs in
Test mode (log only) until its provider account is filled in.

- ⬜ **SMS gateway (DLT-registered)** — *Launch-blocking* — MSG91, Fast2SMS, Kaleyra
  **Code is ready** (Step 6b): any HTTP provider is configured in the admin panel
  (Admin → SMS & Push → SMS Gateway: URL, body, headers, reply fields) — no code change.
  **Owner to do:** (1) DLT registration on an operator portal (Jio/Airtel/Vi) — Entity
  (PE) ID + a 6-character Sender ID (header); (2) register each text from the *SMS
  Templates* tab exactly as shown (edit the wording first if wanted) and paste each DLT
  Template ID there; (3) account with the SMS provider → API key; (4) fill the gateway
  form from the provider's docs, **Send test**, then switch Mode to Live. Until then the
  gateway is in Test mode: SMS are only written to the log.

- ⬜ **Push notifications** — *Needed to scale* — Firebase Cloud Messaging
  **Code is ready** (Step 6b): transaction results, wallet top-ups, balance-request
  approvals, complaint replies and broadcast notifications are pushed to the user's app
  devices; dead tokens are removed. **Owner to do:** create a Firebase project (the same
  one the Flutter app uses), download a service-account key and set it as
  `FCM_SERVICE_ACCOUNT` on the server; check with Admin → SMS & Push → Push → Send test.

- ⬜ **WhatsApp Business API** — *Nice-to-have* — Gupshup, Interakt, Meta Cloud API
  **Code is ready** (2026-12-02): Admin → Integrations → WhatsApp — provider API as data,
  message type → approved template mapping, broadcasts, optional automatic copies of
  chosen SMS types, test send + logs. **Owner to do:** WhatsApp Business account (Meta
  business verification), get templates approved (same variables as the SMS texts), map them.

- ⬜ **Email** — *Nice-to-have* — AWS SES, Zoho Mail, SendGrid, Brevo
  **Code is ready** (2026-12-02): Admin → Integrations → Email (any SMTP service): broadcasts,
  optional copy of every notification, test send + logs. **Owner to do:** SMTP account and a
  sending domain with SPF/DKIM records, fill the form, send a test.

## Infrastructure & ops

- 🟡 **Production hosting** — *Launch-blocking* — built in Step 7 (Docker stack with
  Postgres, HTTPS, deploy script, test server); only the server + domain are missing — see
  **Hosting** above and DEPLOYMENT.md. A managed Postgres (RDS / DO Managed DB) is optional.

- 🟡 **Automated backups** — *Launch-blocking* — built (Step 7b): nightly encrypted
  database + uploads backup, off-site copy via rclone, tested restore. Needs the backup
  bucket + key (Hosting above). For point-in-time recovery use a managed Postgres later.

- 🟡 **Error tracking + uptime monitoring** — *Needed to scale* — built (Step 7c): System
  Health page, background checks and Telegram/webhook alerts, JSON request logs. Add a free
  external uptime monitor on `/health`; Sentry is optional.

---

## Status Log

- **2026-08-25** — Checklist created after building out OTP/PIN auth, cashback,
  referrals, and the DTH/FASTag/OTT operator categories. Nothing on this list
  started yet — everything below the code layer is still simulated/mocked.
- **2026-08-27** — Built the full Add Money backend (order creation, signature-verified
  webhook, idempotent wallet crediting) against a mock payment gateway. Live-tested:
  wallet credits correctly, retried webhooks don't double-credit, forged/missing
  signatures are rejected with 401. Payment gateway item moved to 🟡 — only the real
  vendor account is still outstanding, the integration point is ready for it.
- **2026-08-27** — Added exact credential lists (which keys, where they plug in) under
  the Recharge API aggregator, Payment gateway, and SMS gateway items, so whoever opens
  those vendor accounts knows precisely what to bring back.
- **2026-11-25** — Recharge engine made vendor-ready: any HTTP recharge vendor can be
  configured from the panel (API Parsing Setting) without code; PENDING replies are now
  held and settled by vendor callback or automatic status check; API logs per
  transaction; mock payments and webhook secret locked down; suspended users blocked.
  Tested end to end against a local fake vendor. Recharge aggregator item still ⬜ — it
  needs a real vendor account, not code.
- **2026-11-25** — Commission chain built: differential commission for Retailer /
  Distributor / Master Distributor, amount-range slabs, surcharge (DMT/BBPS), vendor margin
  per operator↔API, TDS withholding, Commission Distribution report with platform margin.
  Confirm the TDS rate and the GST treatment of surcharge with your CA before launch.
- **2026-11-25** — Wallet load built: Razorpay checkout + webhooks, per-user static UPI QR
  auto-credit, top-up charges/limits, Main Payment Summary (Gateway / Static QR / Bank &
  Direct). Balance requests fixed: one UTR per request, the approving distributor's wallet
  is now debited (it wasn't — balance was being created from nothing), managers' own bank
  accounts. Tested against a local stand-in of Razorpay's API; needs a real Razorpay
  account to go live.
- **2026-11-25** — Partner API (API users / B2B) built: token + IP-whitelist auth, recharge /
  bill pay / status / balance with idempotent client_ref, signed outcome callbacks with
  retries, API Users / API Token & Callback / API Document pages. Production needs
  `TRUST_PROXY` set correctly behind the load balancer, or the IP whitelist sees the proxy's IP.
- **2026-12-02** — Remaining code gaps closed: Users list shows the whole downline; penny-drop
  bank verification (DMT beneficiaries, payout accounts); payouts (withdraw to own bank);
  AEPS with fingerprint devices (RD service) in the web panel; real WhatsApp (template API)
  and email (SMTP) sending. Each is set up as data under Admin → Integrations and waits only
  for its vendor account. Hosting/backups/monitoring lines updated to Step 7's state.
