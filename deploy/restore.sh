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

# the files: a dump restores the rows, this restores what they point at
files="${file%.dump}-files.tar"
if [ -f "$files" ]; then
  echo "restore: putting the files back"
  tar -C backups -xf "$files"
  dir=$(tar -tf "$files" | head -1 | cut -d/ -f1)
  docker compose run --rm --no-deps -T -v "$PWD/backups:/backup" --entrypoint sh minio-init -c \
    "mc alias set local http://minio:9000 \"\$MINIO_ROOT_USER\" \"\$MINIO_ROOT_PASSWORD\" >/dev/null && mc mirror --overwrite --quiet /backup/$dir local/noor-files" >/dev/null
  rm -rf "backups/$dir"
else
  echo "restore: no $files — the database is back but the attachments are not" >&2
fi

echo "restore: starting the API again"
docker compose start auth rest web
echo "restore: done — reload the page"
