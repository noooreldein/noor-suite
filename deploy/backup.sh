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

# the files live in MinIO, not in the database: a database dump alone would
# restore a company whose attachments are all gone
files="backups/noor-$stamp-files.tar"
dir="files-$stamp"
docker compose run --rm --no-deps -T --user "$(id -u):$(id -g)" -v "$PWD/backups:/backup" --entrypoint aws files-init \
  --endpoint-url http://files:8333 s3 sync s3://noor-files "/backup/$dir" --only-show-errors
tar -C backups -cf "$files" "$dir" && rm -rf "backups/$dir"
[ -s "$files" ] || { echo "backup failed: $files is empty" >&2; exit 1; }

# keep the last 14 local copies
ls -1t backups/noor-*.dump 2>/dev/null | tail -n +15 | xargs -r rm -f
ls -1t backups/noor-*-files.tar 2>/dev/null | tail -n +15 | xargs -r rm -f
echo "backup: $file ($(du -h "$file" | cut -f1))"
echo "backup: $files ($(du -h "$files" | cut -f1))"
