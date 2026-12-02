#!/usr/bin/env bash
# TEST SERVER ONLY (APP_MODE=staging): test operators + simulated (MOCK) vendors, plans and
# number series, then demo accounts with balances and transactions — what the Flutter
# developer tests against. Refuses to run on a live server.
#   ./deploy/staging-data.sh
set -euo pipefail
cd "$(dirname "$0")/.."
C="docker compose --env-file deploy/.env -f deploy/docker-compose.yml"
grep -qE '^APP_MODE=staging' deploy/.env || { echo "Refusing: deploy/.env must have APP_MODE=staging"; exit 1; }
$C run --rm --no-deps migrate npx tsx prisma/seed.ts
$C run --rm --no-deps -e API_URL=http://api:4000 migrate node scripts/demo-data.mjs
echo "Demo logins: admin 9000000001/admin123, retailers 9000000011-14/pass1234 (OTP = DEV_FIXED_OTP)"
