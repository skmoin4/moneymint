#!/bin/sh
# Restore a backup made by backup.sh.
#   restore.sh <backup.tar.age> <age identity file> [--yes]
# Needs PG* variables for the TARGET database (it is emptied first!) and /uploads mounted
# writable for the KYC files. Without --yes it only decrypts and checks the archive.
set -eu
FILE="${1:?backup file}"; KEY="${2:?age identity (private key) file}"; GO="${3:-}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

age -d -i "$KEY" -o "$WORK/backup.tar" "$FILE"
tar -C "$WORK" -xf "$WORK/backup.tar"
pg_restore --list "$WORK/db.dump" > /dev/null
echo "[restore] archive OK:"; sed 's/^/  /' "$WORK/manifest.txt"
if [ "$GO" != "--yes" ]; then echo "[restore] check only — add --yes to overwrite database ${PGDATABASE:-?} and /uploads"; exit 0; fi

echo "[restore] restoring database ${PGDATABASE}"
psql -q -v ON_ERROR_STOP=1 -c 'SET client_min_messages TO warning; DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;'
pg_restore --no-owner --exit-on-error --dbname="$PGDATABASE" "$WORK/db.dump"
if [ -d /uploads ]; then
  find /uploads -mindepth 1 -delete
  tar -C /uploads -xf "$WORK/uploads.tar"
fi

# Verify: same counts and totals as when the backup was taken, ledger == wallets.
psql -At -v ON_ERROR_STOP=1 > "$WORK/now.txt" <<'SQL'
SELECT 'users=' || count(*) FROM "User";
SELECT 'transactions=' || count(*) FROM "Transaction";
SELECT 'ledger_entries=' || count(*) FROM "LedgerEntry";
SELECT 'ledger_total=' || COALESCE(sum(CASE WHEN type='CREDIT' THEN amount ELSE -amount END), 0) FROM "LedgerEntry";
SELECT 'wallet_total=' || COALESCE(sum(balance), 0) FROM "Wallet";
SQL
if grep -v -e '^created=' -e '^uploads_files=' "$WORK/manifest.txt" | diff - "$WORK/now.txt"; then
  echo "[restore] verified: counts and money totals match the backup"
else
  echo "[restore] MISMATCH between backup manifest and restored database" >&2; exit 1
fi
L=$(grep ledger_total "$WORK/now.txt" | cut -d= -f2); W=$(grep wallet_total "$WORK/now.txt" | cut -d= -f2)
[ "$L" = "$W" ] && echo "[restore] ledger total = wallet total ($L)" || { echo "[restore] ledger != wallets" >&2; exit 1; }
echo "[restore] files restored: $(find /uploads -type f 2>/dev/null | wc -l)"
