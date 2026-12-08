#!/bin/sh
# Dumps the whole database (application data AND auth accounts) to backups/.
#   ./backup.sh            → backups/noor-YYYYmmdd-HHMMSS.dump
# Keep the files off the server too: a backup on the same disk is not a backup.
set -eu
cd "$(dirname "$0")"
[ -f .env ] || { echo "no .env — run ./start.sh first"; exit 1; }

set -a; . ./.env; set +a
mkdir -p backups
stamp=$(date +%Y%m%d-%H%M%S)
file="backups/noor-$stamp.dump"

docker compose exec -T db pg_dump -U postgres -d "$POSTGRES_DB" -Fc > "$file"
[ -s "$file" ] || { echo "backup failed: $file is empty" >&2; rm -f "$file"; exit 1; }

# keep the last 14 local copies
ls -1t backups/noor-*.dump 2>/dev/null | tail -n +15 | xargs -r rm -f
echo "backup: $file ($(du -h "$file" | cut -f1))"
