# MoneyMint — deployment guide

How to run MoneyMint on a server: the live server, and a separate test server for the
Flutter developer. Everything runs in Docker on one Linux machine: PostgreSQL, the API, the
admin panel behind Caddy (automatic HTTPS), and a nightly encrypted backup.

```
Internet ──443──▶ Caddy (web) ──▶ panel files            https://panel.<domain>
                         └──────▶ API (api:4000) ──▶ PostgreSQL (db)      https://api.<domain>
                                     └─ KYC files (uploads volume, encrypted)
backup (cron) ──▶ deploy/backups/*.tar.age (+ optional off-site bucket)
```

## 1. Choose the server

- **Region: India.** RBI requires payment data to be stored only in India. Good options:
  DigitalOcean **Bangalore (BLR1)**, AWS **Mumbai (ap-south-1)** (EC2 or Lightsail),
  Azure Central India, or Indian providers such as E2E Networks.
- **Size to start:** 2 vCPU, 4 GB RAM, 80 GB SSD, Ubuntu 24.04 LTS (≈ ₹2,000–3,500/month).
  Upgrade the size later without changing anything here.
- **How much one server handles** (load test, `backend/scripts/load-test.mjs`, 2026-12-02; app,
  database and the load generator on one 4-core machine, vendor answering in 0.3 s, commission
  chain of 3 levels, every recharge also reading balance + history now and then):

  | Server | `API_WORKERS` | Recharges / second (peak) | ≈ per minute |
  |---|---|---|---|
  | 2 vCPU | 1 | ~40–45 | ~2,500 |
  | 4 vCPU | 3 | ~60–70 | ~4,000 |

  One recharge per second all day is ~86,000 a day, so a 2 vCPU server comfortably covers the
  first several thousand retailers; move to 4 vCPU (and `API_WORKERS=2`–`3` in `deploy/.env`) when
  the System Health page shows the server busy at peak hours. Slow vendors (2 s replies) don't use
  more of the server — requests just wait longer. Beyond ~70/s, the next step is crediting the
  commission chain in batches (a code change) or a separate database server.
- **Test server:** a separate, smaller machine (1–2 vCPU, 2 GB) — never test on the live one.
- Turn on the provider's **automatic server snapshots** (weekly) in addition to our backups.

## 2. Domain names

Create two DNS **A records** pointing to the server's public IP (and two more for the test
server), for example:

| Name | Live | Test |
|---|---|---|
| Admin panel | `panel.yourdomain.in` | `panel-test.yourdomain.in` |
| API | `api.yourdomain.in` | `api-test.yourdomain.in` |

The API domain is what the Flutter app, partners (API users), vendors (callbacks) and Razorpay
(webhook) talk to — choose it once and keep it.

## 3. Prepare the server (once)

```bash
ssh root@SERVER_IP
adduser deploy && usermod -aG sudo deploy          # then log in as deploy with an SSH key
apt-get update && apt-get -y upgrade
apt-get -y install git ufw unattended-upgrades fail2ban
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
curl -fsSL https://get.docker.com | sh && usermod -aG docker deploy
```

Disable password logins for SSH (`PasswordAuthentication no` in `/etc/ssh/sshd_config`).

## 4. Get the code and fill in the settings

```bash
git clone https://github.com/<owner>/moneymint.git && cd moneymint     # a read-only deploy key is enough
cp deploy/.env.example deploy/.env && chmod 600 deploy/.env
nano deploy/.env
```

Fill in at least: `PANEL_DOMAIN`, `API_DOMAIN`, `ACME_EMAIL`, `POSTGRES_PASSWORD`,
`JWT_SECRET`, `DATA_ENCRYPTION_KEY` (each: `openssl rand -hex 32`), and `BACKUP_AGE_RECIPIENT`.

- **`DATA_ENCRYPTION_KEY`**: write it down somewhere safe (password manager). Without it
  Aadhaar numbers and KYC documents can never be read again, also not from backups.
- **Backup key** — make it **on your own computer**, not on the server:
  `age-keygen -o moneymint-backup.key` (install `age` from https://age-encryption.org).
  Put only the printed public key (`age1…`) in `BACKUP_AGE_RECIPIENT`; keep the `.key` file
  in two safe places. The server can create backups but can't read them.

The server refuses to start (with a clear message in `docker compose logs api`) if a secret is
missing or weak, or if a test switch is on in live mode.

## 5. First start

```bash
./deploy/deploy.sh --no-pull
docker compose --env-file deploy/.env -f deploy/docker-compose.yml exec api \
  node dist/scripts/setup.js --admin-phone 98XXXXXXXX --admin-name "Your Name"
```

`setup.js` creates the operator list, telecom circles, payment modes and the first admin, and
prints a temporary password once. Then, in the panel (`https://panel.yourdomain.in`):

1. Log in → **Login Security**: change the password, turn on two-factor login, save the
   recovery codes; then tick "Admin" under *Require two-factor login*.
2. **Add API / APIs** + **API Parsing Setting**: your recharge vendor(s); give each vendor its
   callback URL (shown there, `https://api.yourdomain.in/callback/provider/...`).
3. **SMS & Push**, **KYC → eKYC Settings**, **Settings** (support numbers, app version).
4. Razorpay dashboard → webhook `https://api.yourdomain.in/wallet/add-money/webhook`.
5. Create Master Distributors / Distributors / Retailers under **Users**.

## 6. Updates and rollback

```bash
./deploy/deploy.sh            # git pull, backup, build, migrate, restart, health check
```

Database migrations run automatically before the new API starts (the `migrate` service);
users are only briefly disconnected — the API finishes requests in flight before stopping.
Rollback to an earlier version: `git checkout <commit> && ./deploy/deploy.sh --no-pull`
(migrations only add things, so older code keeps working with a newer database in practice;
for a bad migration restore the pre-update backup, see below).

## 7. Backups

- Every night at 03:00 IST the `backup` service writes `deploy/backups/moneymint-<time>.tar.age`
  (database + KYC files, encrypted to your backup key), keeps 14 days, and — when `RCLONE_*` is
  set in `deploy/.env` — copies it to an off-site bucket (Cloudflare R2, DigitalOcean Spaces,
  AWS S3, Backblaze B2). `deploy.sh` also takes one before every update.
- Run one now: `docker compose --env-file deploy/.env -f deploy/docker-compose.yml run --rm --entrypoint /usr/local/bin/backup.sh backup`
- System Health alerts if no backup was made for 26 hours.

**Restore drill (do it once now, then every 3 months, on the test server):**

```bash
C="docker compose --env-file deploy/.env -f deploy/docker-compose.yml"
# copy the backup file into deploy/backups/ and your private key to ./moneymint-backup.key (temporarily)
R="docker run --rm --network moneymint_default -e PGHOST=db -e PGUSER=moneymint -e PGDATABASE=moneymint \
   -e PGPASSWORD=$(grep ^POSTGRES_PASSWORD= deploy/.env | cut -d= -f2-) -v $PWD/deploy/backups:/backups:ro \
   -v $PWD/moneymint-backup.key:/key:ro -v moneymint_uploads:/uploads --entrypoint /usr/local/bin/restore.sh moneymint-backup"
$R /backups/moneymint-<time>.tar.age /key            # checks the archive only
$C stop api web
$R /backups/moneymint-<time>.tar.age /key --yes      # overwrites the database and KYC files!
$C up -d && shred -u moneymint-backup.key
```

The restore verifies user/transaction/ledger counts and money totals against the backup and
that ledger total = wallet total. The same `DATA_ENCRYPTION_KEY` is needed afterwards.

## 8. Monitoring

- **Alerts:** create a Telegram bot (@BotFather), send it a message, put the token and your chat
  id in `deploy/.env` (`ALERT_TELEGRAM_*`), redeploy, then press *Send test alert* on
  **Admin → System Health**. Alerts: stuck pending transactions, low vendor balance, failed
  partner callbacks, SMS failures, old backups, disk space, stopped background jobs, server errors.
- **Uptime:** add a free external monitor (UptimeRobot, Better Stack) for
  `https://api.yourdomain.in/health` and the panel — it alerts even when the whole server is down.
- **Logs:** `docker compose --env-file deploy/.env -f deploy/docker-compose.yml logs -f api` — one
  JSON line per request; an error reply shows a `requestId` to search for.

## 9. Test server for the Flutter developer

Same steps on the second machine with test domains, and in its `deploy/.env`:

```
APP_MODE=staging
ENABLE_MOCK_PAYMENTS=true      # "Pay" completes without Razorpay
DEV_FIXED_OTP=246810           # every OTP is this code (SMS not needed)
AUTH_RATE_LIMIT=200
OTP_SEND_LIMIT=100              # testers request many OTPs for the same number
```

Then `./deploy/deploy.sh --no-pull && ./deploy/staging-data.sh` — loads simulated vendors,
sample plans and demo accounts (admin `9000000001`/`admin123`, retailers `9000000011`–`14`/
`pass1234`) with balances and transactions. Give the developer: `https://api-test.yourdomain.in`,
the test logins, the fixed OTP, and `docs/app-api/` (guide, OpenAPI, Postman). Contract check
from any computer: `API_URL=https://api-test.yourdomain.in node backend/scripts/contract-test.mjs`.
`staging-data.sh` refuses to run unless `APP_MODE=staging`; simulated vendors never answer in
live mode.

## 10. Growing later

- More traffic: a bigger server first, with `API_WORKERS` raised to match the cores (section 1);
  give PostgreSQL more memory then (`shared_buffers` ≈ 25% of RAM). Then several API containers: rate limits and background
  jobs are already shared through PostgreSQL; set `STORAGE_DRIVER=s3` for KYC files (copy existing
  ones with `node dist/scripts/copyUploadsToS3.js`) and consider managed PostgreSQL (AWS RDS Mumbai,
  DigitalOcean Managed Postgres Bangalore).
- Keep the server patched (`unattended-upgrades`), and run `./deploy/deploy.sh` for app updates.

## Security checklist (live server)

- [ ] `deploy/.env` is `chmod 600`, not in git; `DATA_ENCRYPTION_KEY` and the backup private key
      stored safely off the server
- [ ] Admin password changed, two-factor login required for admins
- [ ] Only ports 22, 80, 443 open; SSH keys only
- [ ] Backup restore drill done; off-site copy configured; provider snapshots on
- [ ] Telegram alerts tested; external uptime monitor on `/health`
- [ ] Razorpay in live mode with the webhook secret; vendors' callback URLs use https
