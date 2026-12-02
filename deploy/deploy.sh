#!/usr/bin/env bash
# Deploy (or update) MoneyMint on this server:  ./deploy/deploy.sh
# Pulls the latest code, takes a backup (when backups are configured), builds the images,
# applies database migrations, restarts the services and waits until the API is healthy.
# Roll back: git checkout <previous commit> && ./deploy/deploy.sh --no-pull
set -euo pipefail
cd "$(dirname "$0")/.."
ENV_FILE=deploy/.env
[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE — copy deploy/.env.example and fill it in"; exit 1; }
C="docker compose --env-file $ENV_FILE -f deploy/docker-compose.yml"
API_DOMAIN=$(grep -E '^API_DOMAIN=' "$ENV_FILE" | cut -d= -f2-)

if [ "${1:-}" != "--no-pull" ]; then git pull --ff-only; fi
export APP_VERSION="$(git rev-parse --short HEAD)"
echo "== Deploying $APP_VERSION"

if $C ps --status running --services 2>/dev/null | grep -qx db && grep -qE '^BACKUP_AGE_RECIPIENT=.+' "$ENV_FILE"; then
  echo "== Backup before update"
  $C run --rm --no-deps --entrypoint /usr/local/bin/backup.sh backup
fi

echo "== Build"
$C build
echo "== Migrate + restart"
$C up -d --remove-orphans

echo "== Waiting for https://$API_DOMAIN/health"
for i in $(seq 1 30); do
  if curl -fsS --max-time 5 "https://$API_DOMAIN/health" >/dev/null 2>&1; then
    echo "== OK: $APP_VERSION is live"
    docker image prune -f >/dev/null
    exit 0
  fi
  sleep 4
done
echo "!! API did not become healthy — check: $C logs --tail 100 api migrate"
exit 1
