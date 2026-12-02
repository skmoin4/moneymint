# MoneyMint API Reference

> **Mobile app developers:** use `docs/app-api/` — `APP_INTEGRATION.md` (guide),
> `openapi.yaml` (exact spec, contract-tested with `npm run test:contract`) and the Postman
> collection. This file is the broader backend reference (admin, partner API, internals).
>
> Recent app-relevant changes: optional `clientRef` (idempotency key) on `POST /recharge`,
> `/bbps/pay`, `/dmt/transfer` — a repeat returns the original transaction with `200
> {duplicate: true}`; PIN errors are now 400 `PIN_REQUIRED`/`PIN_INCORRECT` and 423
> `PIN_LOCKED` (5 wrong → 15 min), changing/disabling a PIN needs the current PIN, forgot-PIN
> via `/auth/pin/reset-request` + `/auth/pin/reset`; new `GET /app/config`,
> `POST|DELETE /app/devices`, `PATCH /auth/me`.


This is the REST API that powers both the admin web panel and the retailer/consumer
mobile app (built separately). Every endpoint below works identically for any client —
there is no separate "app API" and "web API": one backend, one contract.

## How this system actually works

MoneyMint has two front ends talking to **one shared backend**:

1. **The app** — this is where the real business happens. Retailers (and eventually
   end customers) log in from their phone and do the actual recharges, bill payments,
   DMT transfers, and AEPS withdrawals. This is the primary, high-volume traffic source.
2. **The admin web panel** — used by ADMIN / MASTER_DISTRIBUTOR / DISTRIBUTOR to manage
   the platform: configure providers, set commissions, review KYC/complaints, run
   reports. It does not replace the app — it manages what flows in from it.

Every transaction created by the app shows up immediately in the admin panel's
reports, ledger, and dashboard, because both are reading and writing the same
database through the same API. There is nothing app-specific to build on the backend
beyond what's documented here — a Flutter client just needs to call these endpoints.

## Base URL

- Dev: `http://localhost:4000`
- Set via `CORS_ORIGIN` / deployment config in production.

**CORS note for the Flutter dev:** the `cors` middleware only affects browser
requests (it reacts to the `Origin` header, which native HTTP clients like Dio or
`http` don't send). A Flutter app talking to this API is never blocked by CORS —
nothing to configure on the client side for that.

## Auth

All endpoints except `POST /auth/login`, `POST /auth/register` (bootstrap-only, not
for app use), and `GET /health` require:

```
Authorization: Bearer <token>
```

### `POST /auth/login`
```json
// request
{ "phone": "8888888888", "password": "retailer123" }

// response 200
{
  "token": "eyJ...",
  "user": { "id": "uuid", "name": "Test Retailer", "phone": "8888888888", "role": "RETAILER" }
}
```
Login (password, OTP, 2FA step) also returns `refreshToken` and `expiresIn`. `token` is a JWT
valid for `JWT_EXPIRES_IN` (default 30 minutes): send it on every request. When a request
answers `401 { code: "TOKEN_EXPIRED" }`, call `POST /auth/refresh { refreshToken }` → new
`{ token, refreshToken, expiresIn }` (the old refresh token stops working) and repeat the request.

### Sessions (refresh tokens)
- A refresh token lasts `REFRESH_TOKEN_DAYS` (30) after its last use, at most `REFRESH_MAX_DAYS`
  (90) after login; only its SHA-256 is stored (`RefreshToken` table, one family per device).
- Rotation: each refresh replaces it. Two refreshes at the same moment → the loser gets
  `409 REFRESH_TOKEN_ROTATED` (use the tokens the winner stored). A replaced token presented
  again later (a copy) → the whole session is revoked (`SESSION_REUSE_DETECTED` in activity log).
- `401 SESSION_EXPIRED` → log in again. Sessions end on logout, "sign out" from another device,
  log out of all devices, password change/reset, admin 2FA reset, suspension.
- `POST /auth/logout { refreshToken }` (no access token needed) · `GET /auth/sessions`
  (`current` = this device; send `X-Device-Name` at login for a readable name) ·
  `DELETE /auth/sessions/:id` (that device's access token stops at once) ·
  `POST /auth/password/change` returns new tokens for this device and logs out the rest.
- Access tokens issued before sessions existed (no `sid`) keep working until they expire.

Login failures return `401 { "error": "Invalid phone or password" }`. Repeated
failures are rate-limited (30 failed attempts / 15 min per IP; 10 wrong passwords lock the account for 15 min — OTP login still works).

**IP Whitelist only ever applies to ADMIN logins.** If the admin enables an IP
whitelist (Security → IP Whitelist in the panel), it restricts the admin web panel
to specific office IPs — it never blocks retailer/app logins, which come from cell
networks nationwide.

### OTP login (the app's primary login channel)

Mobile number + OTP, no password — this is what the consumer app should use instead
of `/auth/login`. Issues the same kind of session token as password login; both are
just two ways to authenticate the same account.

**`POST /auth/otp/request`**
```json
// request
{ "phone": "9812345678" }
// response 200
{ "sent": true, "expiresInSeconds": 300 }
```
`404` if the phone isn't a registered account (the app never lets an unknown number
self-register — accounts are created by an admin/distributor via `POST /users`).
`429` if requested again within 45 seconds of the last request. `502` if the SMS
gateway refused or could not be reached — the OTP is discarded, so the user can retry
at once. OTP is 6 digits, valid 5 minutes, max 5 verify attempts. (Same `502` on
`/auth/password/reset-request` and `/auth/pin/reset-request`.)

**`POST /auth/otp/verify`**
```json
// request
{ "phone": "9812345678", "otp": "482913" }
// response 200 — identical shape to /auth/login
{ "token": "eyJ...", "user": { "id": "uuid", "name": "...", "phone": "...", "role": "RETAILER" } }
```
`401` on wrong/expired OTP or unknown phone (same generic message either way, to
avoid leaking which phones are registered).

### Transaction PIN (optional second factor on money movement)

A user can opt into a 4-6 digit PIN that's required on every money-movement call
(recharge, BBPS pay, DMT transfer, AEPS withdrawal, wallet transfer) — but NOT on
read-only calls like balance/history. If `pinEnabled` is false (the default), these
endpoints work exactly as documented below with no `pin` field needed.

- `GET /auth/pin/status` → `{ "hasPin": boolean, "pinEnabled": boolean }`
- `POST /auth/pin/set` — `{ "pin": "1234" }` (4-6 digits) — sets/replaces the PIN, does not enable it by itself
- `POST /auth/pin/toggle` — `{ "enabled": true }` — `400` if enabling without a PIN set first

Once `pinEnabled` is true, every money-movement request must include `"pin"` in its
JSON body alongside its normal fields, e.g. `POST /recharge { "operatorCode", "mobileNumber", "amount", "pin": "1234" }`.
Wrong PIN → `401`.

### Forgot password

Same OTP mechanics as login, under a separate `purpose` so a password-reset code
can't be replayed to log in (or vice versa).

- `POST /auth/password/reset-request` — `{ "phone" }` → `{ "sent": true, "expiresInSeconds": 300 }`. Responds identically whether or not the phone is registered, to avoid leaking which numbers have accounts.
- `POST /auth/password/reset` — `{ "phone", "otp", "newPassword" }` → `{ "ok": true }`. On success, every existing session for that account is invalidated (same `tokenVersion` bump as Logout All Devices) — the app should route back to login afterward.

### Session management

- `POST /auth/logout-all` (authenticated) — invalidates every JWT issued to this
  account on every device, immediately. Use for a "Logout All Devices" security
  screen or after a suspected compromise. The current call's own token also stops
  working after this — the app should clear local storage and route to login.
- `GET /auth/login-history` (authenticated) — last 20 successful logins (IP,
  user-agent, timestamp) for a "Last Login Device History" screen. Backed by the
  same activity log every login already writes, not a separate device-tracking
  system, so there's no explicit device naming/fingerprinting — just IP + UA string.

### `GET /auth/me`
Returns the logged-in user's profile + wallet balance. Good for a "who am I" call on
app startup to hydrate state.
```json
{ "id": "uuid", "name": "Test Retailer", "phone": "8888888888", "role": "RETAILER", "walletBalance": "12602.96" }
```

## Roles

| Role | What it means for the app |
|---|---|
| `RETAILER` | Bottom of the hierarchy — the typical app user doing recharges for customers. No downline. |
| `DISTRIBUTOR` | Has retailers under them. Can fund their downline's wallets, see downline reports. |
| `MASTER_DISTRIBUTOR` | Has distributors under them. Same capabilities, one level up. |
| `ADMIN` | Platform owner. Full access, root of the hierarchy. |

A user only ever sees/affects their own downline tree — enforced server-side on every
endpoint, not just in the UI.

## Error format

Every error response, from every endpoint, is:
```json
{ "error": "human-readable message" }
```
with an appropriate HTTP status (`400` validation, `401` unauthenticated, `403`
forbidden/out-of-scope, `404` not found, `409` conflict, `429` rate-limited, `503`
upstream/provider unavailable, `500` unexpected).

## Operations

- `GET /health` — readiness (database answers) → `{status, db}`; 503 when the database is down.
  `GET /health/live` — the process answers (no database), for container health checks.
- Every response carries `X-Request-Id`; a 500 reply includes `requestId` — search the JSON logs for it.
- `POST /auth/password/change { currentPassword, newPassword (8+) }` → `{ token }` (other devices logged out).
- `GET /admin/system-health` (ADMIN) → `{ checks:[{key,label,detail,problem}], alerts, jobs, channels, server }`;
  `POST /admin/system-health/test-alert`. Checks run every 5 min (`services/monitor.ts`) and alert via
  Telegram (`ALERT_TELEGRAM_BOT_TOKEN`, `ALERT_TELEGRAM_CHAT_ID`) and/or `ALERT_WEBHOOK_URL`.
- Live-server config is validated at start (`src/config/env.ts`); MOCK vendors never answer when
  `NODE_ENV=production`. Deployment: `DEPLOYMENT.md`.

## Two-factor login (2FA)

Authenticator-app codes (TOTP, RFC 6238). Any user can turn it on in the panel (Login Security);
the admin can make it mandatory per role.

- Login: `/auth/login` and `/auth/otp/verify` answer `{ twoFactorRequired: true, challengeId, expiresInSeconds }`
  instead of a token when the account has 2FA on. Then `POST /auth/login/2fa { challengeId, code }`
  (6-digit code or a recovery code) → `{ token, user, recoveryCodesLeft? }`. A challenge lasts 5 min,
  5 attempts, single use; an accepted code can't be used again (same 30 s step refused).
- `GET /auth/2fa/status` → `{ enabled, recoveryCodesLeft, requiredForMyRole, requiredRoles }`
- `POST /auth/2fa/setup` → `{ secret, otpauthUrl, qrDataUrl }` (secret stored encrypted, pending)
- `POST /auth/2fa/enable { code }` → `{ enabled, recoveryCodes: [10] }` (shown once; stored hashed)
- `POST /auth/2fa/disable { password, code }` (refused when required for the role)
- `POST /auth/2fa/recovery-codes { code }` → new set
- `PUT /auth/2fa/policy { roles: [...] }` (ADMIN; requiring ADMIN needs the caller's own 2FA on)
- `POST /auth/2fa/reset/:userId` (ADMIN, lost phone: turns it off and ends that user's sessions)
- While 2FA is required for a role and not set up, every authenticated call except `/auth/me`,
  `/auth/2fa/status|setup|enable` and `/auth/logout-all` answers `403 { code: "TWO_FACTOR_SETUP_REQUIRED" }`.
  `user.twoFactorSetupRequired` in the login reply / `/auth/me` says so up front.

## Rate limits

| Limiter | Limit | Applies to |
|---|---|---|
| Auth | 30 **failed** attempts / 15 min per IP (`AUTH_RATE_LIMIT`); 10 wrong passwords lock that account 15 min | login, OTP check, 2FA step, password/PIN reset |
| OTP sending | 5 / 15 min per phone number (`OTP_SEND_LIMIT`) and 30 / 15 min per IP (`OTP_SEND_IP_LIMIT`), plus a 45 s resend cooldown | `/auth/otp/request`, `/auth/password/reset-request`, `/auth/pin/reset-request` |
| General API | 300 / min per logged-in user, else IP (`API_RATE_LIMIT`) | everything else by default |
| Transactions | 20 / min per logged-in user (`TXN_RATE_LIMIT`) | recharge, BBPS pay, DMT transfer, AEPS |
| Partner API | 300 / min per API token | `/api/v1` |

Counters are kept in PostgreSQL (`RateLimitHit`), so several API servers share one limit and a
restart doesn't reset them (`RATE_LIMIT_STORE=memory` switches back to per-process counters).

Limiting is keyed by **user id**, not just IP — so retailers sharing a mobile
carrier's IP (common with carrier-grade NAT) never throttle each other.

---

## Wallet

### `GET /wallet/balance`
```json
{ "balance": "12602.96" }
```

### `GET /wallet/ledger?page=&pageSize=&type=&referenceType=&from=&to=`
Paginated transaction history for the logged-in user's own wallet (credits + debits).

### `GET /wallet/opening-closing?from=&to=`
Opening/closing balance for a date range — useful for a "statement" screen.

### `POST /wallet/transfer` (DISTRIBUTOR/MASTER_DISTRIBUTOR/ADMIN only)
Send funds to a direct downline member.
```json
// request
{ "toUserId": "uuid", "amount": 500, "paymentMode": "CASH", "utrNumber": "optional", "autoCommission": false }
```

### Add Money (wallet top-up)

Three ways money enters a wallet: online checkout (gateway), the user's own static UPI QR
(auto-credit), and a bank-deposit balance request approved by the parent. Gateway:
Razorpay when `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET` are set, the built-in mock when
`ENABLE_MOCK_PAYMENTS=true`, otherwise online top-up is off (`/config` says `enabled:false`).
A wallet is credited only after the gateway confirms the payment — never because the app
says so.

- **`GET /wallet/add-money/config`** → `{ enabled, gateway, keyId?, limits: {min,max}, chargePercents }`.
- **`POST /wallet/add-money/order`** `{ amount }` → `201 { order, checkout }`. `checkout` has
  everything Razorpay's checkout SDK needs: `keyId, orderId, amount (paise), currency, name,
  description, prefill`.
- **`POST /wallet/add-money/verify`** `{ orderId, paymentId, signature }` — call from the
  checkout success handler (`razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`).
  The server checks the signature and that the payment is captured, then credits;
  `{ order, pending }` — `pending: true` means the webhook will credit it shortly.
- **`POST /wallet/add-money/webhook`** — for the gateway. Razorpay: set the URL in the
  dashboard with secret = `RAZORPAY_WEBHOOK_SECRET`, events `payment.captured`,
  `payment.failed`, `qr_code.credited`. Verified with `X-Razorpay-Signature` over the raw body.
  Idempotent; an amount that differs from the order is flagged, never credited.
- **`GET /wallet/add-money/qr`** → the user's own multi-use UPI QR (created on first call):
  `{ qr: { imageUrl, upiId, qrDataUrl } }`. Payments to it credit the wallet automatically.
- **`GET /wallet/add-money/history`** — the user's top-ups (`channel` GATEWAY/QR, `method`,
  `charges`, `netAmount`, `status`, `failureReason`).
- Dev only (`ENABLE_MOCK_PAYMENTS=true` and mock gateway): `POST /mock-pay { gatewayOrderId, method }`,
  `POST /mock-qr-pay { amount }`.

Charges (ADMIN settings): `gatewayCharges` = JSON percent per method
(`{"upi":0,"card":1.8,"netbanking":1.5,"default":1.5}`), `qrChargePercent`, `topupMin`,
`topupMax`. The charge is debited as a separate GATEWAY_CHARGE ledger line.

### Balance requests (bank deposit)

`GET /bank-accounts` lists the accounts the user may deposit into (their parent's own
accounts, or the company's if the parent is the root admin); `?mine=1` lists the accounts a
manager owns. Managers add their own accounts with `POST /bank-accounts`.
`POST /balance-requests { amount, utrNumber, bankAccountId?, paymentMode?, depositedAt? }` —
a UTR can back only one pending/approved request. When a Distributor / Master Distributor
approves, the amount moves from **their** wallet to the requester (insufficient balance →
400); the root admin's approval brings new money into the system.
ADMIN report: `GET /admin/payments?channel=GATEWAY|QR|BANK&from=&to=&user=&status=`.

---

## Vendor identity (non-admin responses)

For every logged-in user except the ADMIN, JSON responses never contain `apiProvider`,
`apiProviderId`, `apiResponse` (the vendor's raw reply), `vendorRefId`, `vendorRef`,
`vendorCommission` / `vendorMargin` or `routingRuleId` — they are removed centrally
(`middleware/redactVendor.ts`). `providerRefId` (the operator reference on the receipt) and
`statusMessage` stay. `GET /recharge/provider-stats` is ADMIN only; managers' CSV exports have no
vendor columns and the `apiProviderId` filter is ignored for them.

## Amounts

Every money amount must be more than 0, at most ₹1,00,00,000 (lower per service) and have at
most 2 decimal places (whole paise): `10.5` and `10.55` are fine, `10.555` gets `400`. Amounts
are never rounded on the server.

## Recharge

### `GET /operators?activeOnly=1`
List operators available to recharge against. **Always pass `activeOnly=1` from the
app** — this filters out any operator the admin has disabled, so the UI never offers
a dead option. (Omitting it, as the admin panel's management screens do, returns
every operator including disabled ones.)
```json
{ "operators": [{ "id": "uuid", "name": "Airtel", "code": "AIRTEL", "type": "PREPAID" }] }
```
`type` is a free-form string, not an enum — today's seeded values are `PREPAID`,
`DTH`, `FASTAG`, `OTT`, `ELECTRICITY`, `GAS`, `DMT`, `AEPS`. **All of "Mobile
Recharge", "DTH Recharge", and "FASTag Recharge" (and any OTT-subscription tile)
are the exact same `POST /recharge` call below** — just with a different
`operatorCode` and whatever the recharge target happens to be in `mobileNumber`
(a DTH subscriber ID, a vehicle/FASTag ID, etc. — the field name is a holdover from
recharge being mobile-first, the value is really just "identifier"). There is no
separate DTH/FASTag/OTT endpoint or engine — group operators client-side by `type`
to build those separate menu tiles.

### `GET /operators/detect?mobileNumber=`
Best-guess operator as soon as enough digits are typed (e.g. showing the Jio logo
while the user is still typing the mobile number) — matched by longest known prefix.
```json
{ "operator": { "id": "uuid", "name": "Jio", "code": "JIO", "type": "PREPAID" }, "circle": { "code": "DEL", "name": "Delhi NCR" } }
// or { "operator": null, "circle": null } if nothing matches (circle is null when the series has no circle set)
```
**This is a heuristic, not authoritative** — numbers can be ported between operators
(MNP), so the app should let the user confirm/override the detected operator rather
than silently locking it in, the same way AP Money's own app does.

### `GET /plans?operatorCode=`
"Explore Plans" — lets the user browse and pick a plan instead of typing an amount
blind. Returns only plans the admin has marked active for that operator.
```json
{
  "plans": [
    { "id": "uuid", "amount": "299.00", "validity": "28 days", "data": "1.5GB/day",
      "talktime": null, "sms": "100/day", "description": null, "category": "Popular" }
  ]
}
```
Selecting a plan just means pre-filling `amount` in the normal `POST /recharge` call
below — plans aren't a separate transaction type.

### `POST /recharge`
```json
// request
{ "operatorCode": "AIRTEL", "mobileNumber": "9812345678", "amount": 199 }

// response 201
{
  "transaction": {
    "id": "uuid", "status": "SUCCESS", "amount": "199", "commission": "3.98",
    "providerRefId": "MOCK-...", "identifier": "9812345678", ...
  }
}
```
The wallet is debited synchronously before the provider is called; on failure the
amount is auto-refunded and `status` is `"FAILED"`. There's a small chance of
`"PENDING"` if the provider never responds — those show up in the admin's Pending
queue and get resolved from there (SMS is sent to the user either way once resolved).

### `GET /recharge/history?page=&pageSize=&status=&type=&search=&from=&to=`
Paginated transaction history (own transactions only for a RETAILER; whole downline
for DISTRIBUTOR+).

---

## BBPS (Bill Payments)

### `POST /bbps/fetch-bill`
```json
{ "operatorCode": "MSEB", "consumerNumber": "1234567890" }
// -> { "bill": { "amount": "...", "dueDate": "...", "consumerName": "..." } }
```

### `POST /bbps/pay`
```json
{ "operatorCode": "MSEB", "consumerNumber": "1234567890", "amount": 450 }
// -> 201 { "transaction": { ... } }
```

---

## DMT (Domestic Money Transfer)

Flow: register + verify a remitter (the sender, a walk-in customer) once, add
beneficiaries under them, then transfer.

- `GET /dmt/remitters` — the logged-in retailer's registered remitters
- `GET /dmt/remitters/search?mobileNumber=` — look up an existing remitter by phone
- `POST /dmt/remitters` — `{ "name", "mobileNumber" }`
- `POST /dmt/remitters/:id/verify` — marks the remitter KYC-verified (mock)
- `GET /dmt/remitters/:id/beneficiaries`
- `POST /dmt/remitters/:id/beneficiaries` — `{ "name", "accountNumber" (6-18 digits), "ifsc" (SBIN0001234 format), "bankName", "verify"?: true }`
  — with `verify: true` the account is checked at the bank first (penny-drop, fee below).
- `POST /dmt/remitters/:id/beneficiaries/:bid/verify` — penny-drop check of a saved beneficiary →
  `{ beneficiary: { verified, verifiedName, nameScore, ... }, fee }`. Fee is debited from the wallet
  (ledger `BANK_VERIFICATION`) and refunded automatically when the vendor gives no answer.
- `GET /dmt/bank-verification` — `{ available, fee, requiredForTransfer }`
- `POST /dmt/transfer` — `{ "remitterId", "beneficiaryId", "amount", "mode": "IMPS" | "NEFT" }` → `201 { "transaction": {...} }`
  Errors: `BENEFICIARY_INVALID` (bank said the account does not exist), `BENEFICIARY_NOT_VERIFIED`
  (admin turned on "money transfer only to verified accounts").

---

## AEPS (fingerprint device / RD service)

The customer's fingerprint is captured on the retailer's device by the device maker's RD
service (Mantra, Morpho/IDEMIA, Startek…, on `127.0.0.1:11100-11120`, HTTP methods
`RDSERVICE` / `CAPTURE` with the `pidOptions` XML from `/aeps/config`). The encrypted PID XML
goes to us unchanged; the Aadhaar number is never stored (only the last 4 digits).

- `GET /aeps/config` — `{ available, outletActive, minWithdrawal, maxWithdrawal, pidOptions }`
- `GET /aeps/banks` — `{ banks: [{ iin, name }] }`
- `POST /aeps/withdrawal` — `{ aadhaarNumber, bankIin, bankName?, customerMobile, pidData, amount, clientRef?, latitude?, longitude? }`
- `POST /aeps/balance-enquiry`, `POST /aeps/mini-statement` — same without `amount`
- → `201 { transaction, receipt: { rrn, balance, statement, bankName, message } }`. A successful
  cash withdrawal **credits** the retailer's wallet (they hand over cash) plus commission;
  `PENDING` is checked automatically. `BIOMETRIC_CAPTURE_FAILED` = bad/empty PID.
- `PUT /aeps/outlets/:userId` (ADMIN) — `{ outletId }` from the AEPS switch's onboarding.

## Withdraw to bank (payouts)

- `GET /payouts/config` — fee, limits, approval rule, KYC/verification requirements
- `GET|POST /payouts/accounts`, `DELETE /payouts/accounts/:id` — own bank accounts (max 3;
  penny-drop checked when available, name compared with KYC)
- `POST /payouts` — `{ accountId, amount, mode: IMPS|NEFT, clientRef, pin? }` → `{ payout }` with
  status `REQUESTED` (waiting for admin approval), `PROCESSING`, `SUCCESS` (UTR) or `FAILED`
  (refunded). Amount + fee are debited at once (ledger `PAYOUT`, `PAYOUT_FEE`).
- `GET /payouts` — own history
- Admin: `GET /admin/payouts` (managers: their network, read-only), `POST /admin/payouts/:id/approve|reject|check-status|mark`
- Vendor webhook: `/callback/payout/:token` (URL shown on Integrations → Payouts).

## Integrations (ADMIN) — `/admin/integrations/:kind`

`kind` = `bank_verify`, `payout`, `aeps`, `whatsapp`, `email`. `GET` returns
`{ mode, name, apiKeyHint, hasApiKey, hasApiSecret, config, modes }` (secrets never returned);
`PUT { mode, name, apiKey?, apiSecret?, config }` (empty secret = keep). Test mode is refused on
a live server. Extra: `POST /bank_verify/test`, `POST /whatsapp/test { phone, purpose }`,
`POST /email/test { to }`, `GET /whatsapp/logs`, `GET /email/logs`.

- **WhatsApp**: any HTTP provider (Meta Cloud API, Gupshup, Interakt…). Each message type
  (same types as SMS) maps to a Meta-approved template (`TYPE=template:language`); the variables
  are those of the SMS text, in order (`{var1}`…, `{params_json}`, `{params_meta}`). Types listed in
  "send automatically" go out on WhatsApp next to the SMS. Broadcasts use `ANNOUNCEMENT`.
- **Email**: any SMTP service (SES, Zoho, SendGrid…); password is the write-only secret.
  Optional email copy of every in-app notification to users who have an email.

---

## Cashback & Referrals

Both of these are **automatic, server-side side effects of a successful transaction**
— there's no separate endpoint the app calls to "claim" cashback or a referral
reward. They land as extra credits on the user's wallet, distinguishable in
`/wallet/ledger` by `referenceType`: `"CASHBACK"` and `"REFERRAL_REWARD"`.

- **Cashback**: if an admin has an active `CashbackOffer` matching the operator (or
  a platform-wide offer) and the transaction amount clears its minimum, the best
  (highest-percent) matching offer's cashback is credited to the transacting user's
  own wallet the moment the transaction settles SUCCESS.
- **Referral reward**: if the transacting user was created with a `referredByCode`
  (see `POST /users` below), a configurable percentage of every successful
  transaction they make is credited to the **referrer's** wallet, not their own.

### `GET /wallet/cashback-summary`
Total cashback earned + last 100 cashback ledger entries, for a "Cashback earned"
screen.
```json
{ "totalCashback": "142.50", "entries": [ { "amount": "7.50", "description": "...", "createdAt": "..." } ] }
```

### `GET /users/my-referrals`
"Refer Friends" screen: the logged-in user's own referral code to share, who they've
referred, and total reward earned so far.
```json
{
  "referralCode": "MM7K2QXP",
  "referredUsers": [{ "id": "uuid", "name": "...", "phone": "...", "createdAt": "..." }],
  "totalEarned": "310.00"
}
```
Note: today an account is only created via the admin/distributor-driven `POST /users`
(there's no public self-signup), and that endpoint accepts an optional
`"referredByCode"` field to link the new account to whoever referred them — so
"sharing a referral code" in practice means the referred person gives that code to
whoever is onboarding them, not a self-serve signup flow.

---

## KYC

Aadhaar numbers are stored AES-256-GCM encrypted (`DATA_ENCRYPTION_KEY`) with only the last 4
digits readable and a keyed hash for duplicate detection; responses show `aadhaarMasked`
(`XXXX XXXX 1234`). Documents are encrypted on disk (`UPLOAD_DIR`) and served only to their
owner or an admin (admin views are written to the activity log).

User:
- `GET /kyc/me` → `{ kycStatus, latest, drafts, documentTypes, maxFileBytes, aadhaarOtpAvailable, verifiedAadhaar }`
- `POST /kyc/documents` — multipart `type` + `file` (PAN_CARD, AADHAAR_FRONT, AADHAAR_BACK, PHOTO
  required; SHOP_PHOTO, BANK_PROOF optional; JPG/PNG, or PDF except photos; 5 MB; type checked
  from content). Replaces an earlier draft of that type. 409 while PENDING/APPROVED.
- `DELETE /kyc/documents/:id` (drafts only), `GET /kyc/documents/:id/file`
- `POST /kyc/ekyc/aadhaar/otp {aadhaarNumber}` → `{sessionId, expiresInSeconds}`; `POST /kyc/ekyc/aadhaar/verify {sessionId, otp}` → `{verified, name}` (3 tries, 10 min)
- `POST /kyc` — `{ fullName, dateOfBirth (YYYY-MM-DD, 18+), aadhaarNumber (checksum-validated), panNumber, address, pincode, shopName?, ekycSessionId? }`;
  required documents must be uploaded. One submission at a time (atomic). With an eKYC vendor:
  PAN is checked and name-matched; with auto-approve on, valid PAN + OTP-verified Aadhaar +
  names ≥ 60% match + no duplicate → APPROVED immediately.

Staff:
- `GET /kyc/requests?status=&search=&page=` — admin: all; MD/Distributor: their whole downline (read-only).
- `GET /kyc/requests/:id` — details, eKYC results, `duplicates` (other accounts with the same
  Aadhaar/PAN), history, `canReview`, `canViewDocuments` (admin only).
- `POST /kyc/requests/:id/approve {remarks?}` / `reject {remarks, badDocuments?: [types]}` — ADMIN only,
  atomic; on reject the documents not listed in `badDocuments` are copied back as the user's drafts.
  The user gets a notification + push (`data.type = KYC`).
- `POST /kyc/requests/:id/verify-pan` — re-run the PAN check (ADMIN).
- `GET/PUT /kyc/settings` — `requiredForServices` (setting `kycRequiredForServices`: recharge, bills,
  DMT, AEPS answer `403 {code: "KYC_REQUIRED"}` without approved KYC; admins exempt) and the eKYC
  vendor `{mode OFF|MOCK|HTTP, name, apiKey?, apiSecret?, autoApprove, httpConfig}`; `POST /kyc/settings/test-pan`.
  Testing: `node scripts/fake-ekyc.mjs` (settings to use are in its header comment).

AEPS: the customer's Aadhaar is sent to the vendor only; transactions keep `XXXXXXXX1234`.

---

## Complaints

- `POST /complaints` — `{ "subject", "description", "transactionRef"? }`
- `GET /complaints` — the logged-in user's own complaints

---

## Balance Requests (retailer deposits cash → parent approves)

- `GET /bank-accounts` — active bank accounts to deposit into
- `GET /bank-accounts/:id/upi-qr?amount=` — real scannable UPI QR (`upi://pay?...` deep link + PNG data URL) for one of those accounts
- `POST /balance-requests` — `{ "amount", "utrNumber" }` — file a claim after depositing
- `GET /balance-requests` — the logged-in user's own claims + status

---

## Notifications (in-app)

- `GET /broadcast/my-notifications` — `{ "notifications": [...], "unreadCount": n }`.
  When the server has `FCM_SERVICE_ACCOUNT`, every notification here — and also each
  transaction result (SUCCESS/FAILED) and wallet top-up — is sent as an FCM push to the
  user's registered devices (`POST /app/devices`); push `data` carries
  `type` (`TRANSACTION`, `WALLET_TOPUP`, `BALANCE_REQUEST`, `COMPLAINT`, `ANNOUNCEMENT`)
  and ids such as `transactionId`. Refresh this list when a push arrives.
- `POST /broadcast/my-notifications/mark-read` — marks all as read

---

## Notices (platform-wide banner)

- `GET /notices/active` — the current announcement banner, if any (`{ "notice": { "message": "..." } | null }`)

---

## Recharge lifecycle: SUCCESS, FAILED or PENDING

`POST /recharge` (and `/bbps/pay`, `/dmt/transfer`) can return a transaction in any of
three states — the app must handle all three:

- `SUCCESS` — done. Commission/cashback already credited.
- `FAILED` — the amount is already refunded to the wallet.
- `PENDING` — the vendor accepted it but hasn't confirmed yet (common with real vendors).
  The wallet stays debited. Show "Processing" and poll
  `GET /recharge/status/:id` every ~10s (it returns `{ transaction }` with `status`,
  `providerRefId`, `statusMessage`). The server settles it when the vendor's callback
  arrives, or by asking the vendor (status check) — automatically every 2 minutes in the
  background, and on demand when this endpoint is polled after 30s.

## Complaints (support tickets) and reports

**Complaints** — each has a `ticketNo`, `category`, `priority`, assignee and a message thread
(`ComplaintMessage`; staff can add internal notes users never see).
- User: `POST /complaints {subject, description, transactionRef?, category?}` (transaction must be
  theirs; one open ticket per transaction; pending transaction → HIGH priority), `GET /complaints`,
  `GET /complaints/:id` (public messages), `POST /complaints/:id/messages` (reopens a RESOLVED ticket;
  CLOSED → 409).
- Staff (ADMIN: all tickets; MD/Distributor: whole downline): `GET /complaints/team?status=&priority=&category=&assigned=me|unassigned&search=&from=&to=`
  (search matches ticket #, mobile, name, subject, transaction id; returns status `counts`),
  `GET /complaints/team/assignees`, `GET /complaints/team/:id` (thread incl. internal notes + linked
  transaction), `POST /complaints/team/:id/messages {message, internal?}` (first public reply → IN_PROGRESS),
  `PATCH /complaints/team/:id {status?, priority?, category?, assignedToId?}` (assign to an admin or
  yourself). Public replies and status changes create an in-app notification for the user.
  Legacy `PATCH /complaints/:id {status, adminRemarks}` still works.

**Reports** (`/reports`, ADMIN all / managers their downline; `from`/`to` dates):
- `GET /reports/account-summary?userId=` — opening, credits/debits by reason, closing, and a
  `difference` check (should be 0).
- `GET /reports/activation?role=` — accounts created in the period: KYC, first/last transaction,
  success count/amount, activated yes/no.
- `GET /reports/distributor-primary` — per MD/distributor: primary (received), secondary (passed
  down), downline sales, active retailers, commission earned.
- `GET /reports/cashback` — cashback and referral rewards per user.
- `GET /recharge/profit-report` (ADMIN) — vendor margin + surcharge − commission (chain, gross) −
  cashback − referral − rent.

## Partner API (API users / B2B) — `/api/v1`

For other businesses' servers. The admin enables API access per user (`/api-access/users`);
the user generates a token, whitelists server IPs and sets a callback URL
(`/api-access/me…`). The full reference with examples is the panel's **API Document**
page (`admin/src/pages/ApiDocumentPage.tsx`).

- Auth: header `X-Api-Token` (or `token` param) **and** the request IP must be whitelisted.
  Behind a proxy/load balancer set `TRUST_PROXY` so the real IP is seen. 300 req/min per token.
- Endpoints (GET or POST): `/balance`, `/operators`, `/recharge {number, amount, operator, client_ref}`,
  `/bill/fetch {operator, consumer_no}`, `/bill/pay {operator, consumer_no, amount, client_ref}`,
  `/status {client_ref | txn_id}`.
- `client_ref` is unique per user (DB constraint): a repeat returns the original transaction
  with `duplicate: true` — never a second recharge, even under concurrent retries.
- `status`: SUCCESS / PENDING / FAILED / REFUNDED, or ERROR (rejected, nothing created).
- Callbacks: on SUCCESS/FAILED/REFUNDED a callback is queued in the same DB transaction as the
  settlement and sent to the user's URL (POST JSON + `X-MoneyMint-Signature` = HMAC-SHA256 of
  the body with the user's callback secret, or GET with `&signature=` over the query string).
  Retried after 1, 5, 15, 60, 180 min; visible and re-sendable in the panel. Callback URLs
  that resolve to private/local addresses are refused (set `ALLOW_PRIVATE_CALLBACKS=true`
  only for local testing).
- Tokens are stored only as SHA-256 hashes and shown once.

Panel endpoints: `GET/POST /api-access/users`, `PATCH /api-access/users/:userId {isActive}`,
`GET /api-access/candidates?search=` (ADMIN); `GET/PUT /api-access/me`,
`POST /api-access/me/token`, `POST /api-access/me/callback-secret`,
`GET /api-access/me/callbacks`, `POST /api-access/me/callbacks/:id/resend`,
`POST /api-access/me/test-callback`. Login responses include `user.apiEnabled`.

## Commission chain, surcharge & vendor margin

Every user has a commission pack (`PATCH /users/:id/commission` by their parent). A pack
holds slabs per operator, each `COMMISSION` (paid to the user) or `SURCHARGE` (charged on
top of the amount), `PERCENT` or `FLAT`, optionally limited to an amount range (narrowest
matching range wins; a pack-level fallback commission covers operators with no slab).

On a successful transaction:
- the user earns their own rate (if it is a commission);
- each upline below ADMIN earns its own rate minus the best rate below it (never negative;
  uplines with no rate for the operator are skipped);
- TDS (`commissionTdsPercent` setting) is withheld from each payout; payouts are recorded in
  `CommissionPayout` and credited to wallets as COMMISSION ledger entries;
- the vendor's margin (set per operator↔API mapping) is recorded on the transaction and
  the vendor float is debited by amount − margin.
A surcharge is debited with the amount (`deduction = amount + surcharge`, separate
SURCHARGE ledger line) and refunded with it on failure. A refund reverses the whole chain.

Endpoints (`/commission-slabs`, managers read, ADMIN writes):
`GET /` packs with slabs · `POST /` create · `DELETE /:packId` (only if no users) ·
`POST /:packId/clone {name}` · `PUT /:packId/global-rate` ·
`POST /:packId/slabs` / `PATCH /:packId/slabs/:slabId` `{ operatorId, chargeType, commissionType, value, minAmount?, maxAmount? }`
(overlapping ranges are rejected) · `DELETE /:packId/slabs/:slabId` ·
`POST /:packId/bulk { operatorType, chargeType, commissionType, value }` ·
`GET /distribution-report?from=&to=` (per-user gross/TDS/net; ADMIN also gets the platform
margin) · `GET /payouts/:transactionId`.
Any user: `GET /users/my-commission`. Vendor margin: `PATCH /operators/mappings/:id { vendorCommissionType, vendorCommissionValue }`.

## Custom API routing ("API Routing") — ADMIN, `/routing-rules`

Chooses which vendors (API providers) a recharge/bill/DMT transaction goes to, in which order
(`services/routing.ts`, called from `processProviderTransaction` — so app, panel, queue and
partner API traffic are all routed; AEPS is not). Rules are checked by `priority` (lowest
first); the first active rule whose conditions all match wins; empty condition = any:
`operatorId` (or `operatorType` when no operator), `circleId` (from the number series —
`OperatorPrefix.circleId`, longest prefix, mobile types only), `minAmount`/`maxAmount`,
`amountList` ("149,199,299"), `userId` (or `userPhone` when saving), `source` APP|WEB|API,
`timeFrom`/`timeTo` (HH:MM India time, may cross midnight). Action: `providerIds` (1–5, in order)
and `exclusive` (true = only these; false = then the operator's normal API 1→5 list).

A rule's vendor is used only where it has an active operator↔API mapping (its operator code and
margin live there); saving a rule for one operator with an unmapped vendor is refused, and a
generic rule none of whose vendors serve the operator is skipped. Failover rules are unchanged
(next vendor only when the previous provably did not get the request). Transactions record
`routingRuleId` and `circleCode`; `GET /admin/transactions/:id/logs` returns `routing`.

- `GET /routing-rules` (with operator/circle/user/provider names, `matchCount`, `lastMatchedAt`)
- `POST /routing-rules`, `PUT /routing-rules/:id` — body as above; `PATCH /routing-rules/:id {isActive}`; `DELETE /routing-rules/:id`
- `POST /routing-rules/preview` — `{operatorCode, number, amount, userPhone?, source?, time?}` →
  `{operator, circle, rule, chain:[{order, provider, operatorCode, willSkip}], checked:[{name, priority, result}]}` — nothing is sent.
- Number series: `POST /operators/prefixes {prefix, operatorId, circleId?}`, `PATCH /operators/prefixes/:id {circleId}`.

## Vendor integration (API Parsing Setting) — ADMIN

Each API provider is either `MOCK` (built-in simulator) or `HTTP` (a real vendor described
by configuration — no code per vendor).

- `GET /providers/:id/integration` → `{ integrationType, httpConfig, callbackUrl, mappings }`
- `PUT /providers/:id/integration` `{ integrationType, httpConfig }` — see
  `src/services/providerConfig.ts` for every field. Creates the callback URL on first save.
- `POST /providers/:id/callback-token` — rotate the callback URL.
- `POST /providers/:id/preview-request` `{ httpConfig }` — the rendered request with sample values.
- `POST /providers/:id/test-parse` `{ httpConfig, kind: REQUEST|STATUS_CHECK|CALLBACK, sample }`.
- `GET /providers/:id/logs?kind=&limit=` — recent requests, status checks and callbacks
  (credentials masked).
- `PATCH /operators/mappings/:id` `{ providerOperatorCode }` — the vendor's code for an operator.
- `GET /providers` never returns `apiKey`/`apiSecret` in full (key is masked, secret hidden).

Routing rules: API 1→5 in priority order. The next API is tried only when the vendor was
unreachable, disabled or out of Wallet 1 float — or, if the `failoverOnFailure` setting is
`"true"`, when a vendor replied FAILED. A PENDING reply is never re-sent elsewhere.
A request that times out after being sent stays PENDING (it may still go through).

Callback endpoint (public, for vendors): `GET|POST /callback/provider/:code?token=…` plus
the vendor's params. Authenticated by the token (and optional IP allowlist). Callbacks for
transactions that are already settled, or that an admin re-sent to a different API, are
logged and ignored — a vendor reporting FAILED for a SUCCESS transaction is flagged in the
log for manual refund.

Admin: `POST /admin/transactions/:id/check-status`, `GET /admin/transactions/:id/logs`.

### Testing with the fake vendor

`npm run fake-vendor` starts a stand-in vendor on port 4100 (see `scripts/fake-vendor.ts`;
outcome depends on the amount's last digit: 1 fail, 3 pending→success callback, 5 pending
→ status check, 7 pending→failure callback, else success). Configure a provider with API key
`fake-token-123`, member id `M1001`, recharge URL
`http://localhost:4100/api/recharge?member_id={memberid}&token={apikey}&number={mobile}&amount={amount}&op={opcode}&txnid={txnid}`,
status field `status`, success `SUCCESS`, failure `FAILURE`, op ref `opid`, vendor ref `txid`,
status URL `http://localhost:4100/api/status?member_id={memberid}&token={apikey}&txnid={txnid}`,
callback params `txnid` / `status` / `opref` / `vendor_txid`. Then restart the fake vendor
with `FAKE_VENDOR_CALLBACK="<callback URL shown on the page>"`.

## Users list (MASTER_DISTRIBUTOR/DISTRIBUTOR/ADMIN)

`GET /users?scope=downline|direct&role=&status=&parentId=&search=&page=&pageSize=` —
`scope=downline` (default in the panel) lists everyone below the caller (admin: everyone);
each row has `parent`, `directUsers`, `isDirect`, `kycStatus`, `twoFactorEnabled`. Without
`page` the old unpaged array shape is returned.

## Users: status (MASTER_DISTRIBUTOR/DISTRIBUTOR/ADMIN)

`PATCH /users/:id/status` `{ status: ACTIVE | INACTIVE | SUSPENDED }` for anyone in the
caller's downline. A non-ACTIVE user can't log in and every request from an existing
session gets `403`.

## Admin: Transaction History & Pendings (MASTER_DISTRIBUTOR/DISTRIBUTOR/ADMIN)

Powers the panel's Transaction History and Pendings screens. Scope is the caller's whole
downline (the entire platform for ADMIN). Provider `apiKey`/`apiSecret` are never included;
`apiProvider.walletBalance` (the "apibalance" column) is included for ADMIN only.

Clients should send `X-Client-Source: WEB` (web panel) or `APP` (mobile app, the default) on
money-movement calls; it is stored as `transaction.source` and shown/filterable as "Source".
Other values: `MANUAL` (admin Add Transaction), `QUEUE` (Q Recharge).

### `GET /admin/transactions`
Query (all optional): `from`, `to` (ISO date or datetime), `mobile`, `user` (name/phone),
`txnId` (prefix), `opRefId`, `status`, `type` (RECHARGE/BBPS/DMT/AEPS), `operatorId`,
`apiProviderId`, `source`, `amount`, `parentUser` (name/phone), `blankOpTxn=1`,
`blankResponse=1`, `onlyComplaints=1`, `disablePaging=1`, `page`, `pageSize` (≤200),
`order=asc|desc`.
Returns `{ transactions, total, page, pageSize, summary }` — `summary` has
`{ count, amount }` per status for the whole filtered set (the S/F/P/R chips).

### `GET /admin/transactions/export` — same filters, CSV download (max 5000 rows).

### `POST /admin/transactions/:id/action` (ADMIN only)
Settling or refunding by hand moves money without the vendor's word, so managers can view
their network's transactions and use `check-status`, but only the admin can act.
`{ outcome: "SUCCESS" | "FAILED" | "REFUND", providerRefId?, remark? }`
- SUCCESS / FAILED settle a PENDING transaction (FAILED refunds the user).
- REFUND reverses a SUCCESS transaction: the user gets the full amount back; commission,
  cashback and referral reward are debited back from whoever received them; the provider's
  Wallet 1 float is credited back; status becomes REFUNDED.

### `POST /admin/transactions/bulk-action` (ADMIN only) — `{ ids: string[] (≤500), outcome }`
Applies the same outcome to each row independently. Returns `{ done, failures: [{ id, error }] }`.

### `POST /admin/transactions/send-to-api` (ADMIN only)
`{ ids: string[], apiProviderId, background?: boolean }` — re-submits PENDING rows to the
chosen provider. If that provider is unreachable the row stays PENDING. With
`background: true` it returns `202 { queued }` immediately.

## SMS & Push (ADMIN) — `/messaging`

Every SMS goes through `sendSms(phone, purpose, vars)` (`services/sms.ts`): the text comes
from the editable template for that purpose (must match the DLT-registered text), the
gateway from the saved configuration. Every attempt is logged in `SmsLog` (status
`SENT`/`FAILED`/`SKIPPED`, provider message id, HTTP status, error). With a live gateway,
OTPs are masked (`******`) in the log; in Test mode they stay readable for development.

- `GET /messaging/sms/gateway` → `{ mode: "MOCK"|"HTTP", name, senderId, entityId, apiKeyHint, hasApiKey, httpConfig }` (the key itself is never returned).
- `PUT /messaging/sms/gateway` — same fields + optional `apiKey` (omit/empty keeps the stored key).
  `httpConfig`: `method` GET|POST, `url`, `contentType` JSON|FORM, `bodyTemplate`, `headers`
  (one `Name: value` per line), `timeoutSeconds`, `mobileFormat` "10"|"91", `varsSeparator`,
  `successField` + `successValues` (comma list; empty field = any 2xx), `messageIdField`, `errorField`.
  Placeholders: `{apikey} {senderid} {entityid} {templateid}` (DLT id) `{vendortemplateid} {mobile}
  {message}` (filled text) `{vars}` (values joined) `{var1}…{var9}`.
- `GET /messaging/sms/templates` → `{ templates: [{ purpose, label, defaultContent, content, variables, dltTemplateId, vendorTemplateId, isActive }] }`.
  Purposes: LOGIN_OTP, PASSWORD_RESET_OTP, PIN_RESET_OTP, TRANSACTION_SUCCESS, TRANSACTION_FAILED, WALLET_TOPUP, BALANCE_REQUEST_APPROVED, ANNOUNCEMENT.
- `PUT /messaging/sms/templates/:purpose` — `{ content, dltTemplateId, vendorTemplateId, isActive }`; unknown placeholders → 400; OTP texts must contain `{otp}`.
- `POST /messaging/sms/preview` — `{ purpose, httpConfig, senderId?, entityId? }` → the exact request with sample values (key shown as `{apikey}`).
- `POST /messaging/sms/test` — `{ phone, purpose }` → `{ ok, error, log }` (sends with sample values).
- `GET /messaging/sms/logs?status=&purpose=&phone=&page=` → `{ logs, total, page, pageSize }`.
- `GET /messaging/push/status` → `{ configured, projectId, devices, usersWithDevices }`.
- `POST /messaging/push/test` — `{ phone, title, body }` → `{ status: SENT|PARTIAL|FAILED|NO_DEVICE, devices, delivered, error? }`.
- `GET /messaging/push/logs` → last 100 pushes with user.

Push (`services/push.ts`): FCM HTTP v1 with the service account in `FCM_SERVICE_ACCOUNT`;
tokens FCM reports as unregistered are deleted. SMS alerts on transactions follow the
provider's "SMS alert on success/failure" switches; API-user transactions get no push.

Testing: `node scripts/fake-messaging.mjs` (:4400) is a fake SMS provider + fake FCM — see
the comment at its top for the gateway settings and the env vars to start the backend with.

## Known gaps / roadmap (not built yet, flag if the app needs them)

- WhatsApp / email / SMS go out through the providers set up under Admin → Integrations and
  SMS & Push; each has a Test mode that only logs (`WhatsappLog`, `EmailLog`, `SmsLog`).
- **Static content pages are intentionally NOT a backend concern** — Privacy Policy,
  Refund Policy, T&C, User Agreement, About Us, Contact Us info, and in-app language
  switching are hardcoded in the Flutter app by design decision, not an oversight.
  No `/content/*` endpoint exists or is planned for these.
