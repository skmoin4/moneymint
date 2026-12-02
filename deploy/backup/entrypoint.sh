#!/bin/sh
# Runs backup.sh on BACKUP_SCHEDULE (cron syntax, UTC; default 21:30 UTC = 03:00 IST).
set -eu
SCHEDULE="${BACKUP_SCHEDULE:-30 21 * * *}"
echo "$SCHEDULE /usr/local/bin/backup.sh >> /proc/1/fd/1 2>&1" > /etc/crontabs/root
echo "[backup] scheduled: $SCHEDULE (UTC)"
exec crond -f -l 8
