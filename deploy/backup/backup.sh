#!/bin/sh
# One backup: database (pg_dump custom format) + uploaded KYC files, packed into one archive
# and encrypted with age to BACKUP_AGE_RECIPIENT (a public key — the server cannot decrypt it).
# Keeps BACKUP_KEEP_DAYS days locally; copies to RCLONE_REMOTE (e.g. "offsite:moneymint-backups")
# when set. Records the time in SystemSetting "lastBackupAt" for the monitor.
set -eu
: "${BACKUP_AGE_RECIPIENT:?set BACKUP_AGE_RECIPIENT (age public key, age1...)}"
KEEP="${BACKUP_KEEP_DAYS:-14}"
OUT_DIR="${BACKUP_DIR:-/backups}"
TS="$(date -u +%Y%m%d-%H%M%S)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "[backup] $TS start"
pg_dump --format=custom --no-owner --file="$WORK/db.dump" "${PGDATABASE:-moneymint}"
pg_restore --list "$WORK/db.dump" > /dev/null   # the dump must be readable
if [ -d /uploads ]; then tar -C /uploads -cf "$WORK/uploads.tar" .; else tar -cf "$WORK/uploads.tar" -T /dev/null; fi

# What a restore must reproduce — checked by restore.sh.
psql -At -v ON_ERROR_STOP=1 > "$WORK/manifest.txt" <<'SQL'
SELECT 'users=' || count(*) FROM "User";
SELECT 'transactions=' || count(*) FROM "Transaction";
SELECT 'ledger_entries=' || count(*) FROM "LedgerEntry";
SELECT 'ledger_total=' || COALESCE(sum(CASE WHEN type='CREDIT' THEN amount ELSE -amount END), 0) FROM "LedgerEntry";
SELECT 'wallet_total=' || COALESCE(sum(balance), 0) FROM "Wallet";
SQL
echo "created=$TS" >> "$WORK/manifest.txt"
echo "uploads_files=$(tar -tf "$WORK/uploads.tar" | grep -vc '/$' || true)" >> "$WORK/manifest.txt"

FILE="$OUT_DIR/moneymint-$TS.tar.age"
tar -C "$WORK" -cf - db.dump uploads.tar manifest.txt | age -r "$BACKUP_AGE_RECIPIENT" -o "$FILE.part"
mv "$FILE.part" "$FILE"
echo "[backup] wrote $FILE ($(du -h "$FILE" | cut -f1))"

find "$OUT_DIR" -name 'moneymint-*.tar.age' -mtime "+$KEEP" -print -delete | sed 's/^/[backup] removed old /'

if [ -n "${RCLONE_REMOTE:-}" ]; then
  rclone copy "$FILE" "$RCLONE_REMOTE" && echo "[backup] copied to $RCLONE_REMOTE"
  rclone delete --min-age "${BACKUP_REMOTE_KEEP_DAYS:-60}d" --include 'moneymint-*.tar.age' "$RCLONE_REMOTE" || true
fi

psql -q -v ON_ERROR_STOP=1 -c "INSERT INTO \"SystemSetting\" (key, value, \"updatedAt\") VALUES ('lastBackupAt', '$(date -u +%Y-%m-%dT%H:%M:%SZ)', now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, \"updatedAt\" = now()"
echo "[backup] $TS done"
