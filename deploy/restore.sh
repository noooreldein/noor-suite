#!/bin/sh
# Puts a dump back into the running database.
#   ./restore.sh backups/noor-20261208-160000.dump
# Stops the API first so nothing writes while the tables are replaced.
set -eu
cd "$(dirname "$0")"
[ $# -eq 1 ] || { echo "usage: ./restore.sh <file.dump>"; exit 1; }
file=$1
[ -f "$file" ] || { echo "no such file: $file"; exit 1; }
[ -f .env ] || { echo "no .env — run ./start.sh first"; exit 1; }

set -a; . ./.env; set +a

echo "restore: stopping the API"
docker compose stop web rest auth

echo "restore: loading $file"
docker compose exec -T db pg_restore -U postgres -d "$POSTGRES_DB" \
  --clean --if-exists --no-owner --no-privileges < "$file"

echo "restore: starting the API again"
docker compose start auth rest web
echo "restore: done — reload the page"
