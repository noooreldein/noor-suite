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
# --no-privileges drops every GRANT the dump carries. The rows come back and the
# app cannot read a single one: the first request after a restore answers
# 42501 "permission denied for table ns_files", which reads like a broken door
# and is really a restore that threw the permissions away. Keep --no-owner (the
# dump's owner may not exist on the target) and keep the privileges.
docker compose exec -T db pg_restore -U postgres -d "$POSTGRES_DB" \
  --clean --if-exists --no-owner < "$file"

# the files: a dump restores the rows, this restores what they point at
files="${file%.dump}-files.tar"
if [ -f "$files" ]; then
  echo "restore: putting the files back"
  # after a clean start the storage gateway needs a moment: this waits for it
  docker compose run --rm --no-deps -T files-init >/dev/null
  tar -C backups -xf "$files"
  # The first entry names the directory the archive expands to. Read it without a pipeline:
  # `tar -tf ... | head -1 | cut -d/ -f1` succeeds even when tar fails, leaving an empty name,
  # and the sync below would then push /backup itself at the bucket.
  listing=$(tar -tf "$files") || { echo "restore: cannot read $files" >&2; exit 1; }
  dir=$(printf '%s\n' "$listing" | head -1 | cut -d/ -f1)
  [ -n "$dir" ] || { echo "restore: $files names no directory" >&2; exit 1; }
  docker compose run --rm --no-deps -T --user "$(id -u):$(id -g)" -v "$PWD/backups:/backup" --entrypoint aws files-init \
    --endpoint-url http://files:8333 s3 sync "/backup/$dir" s3://noor-files --only-show-errors
  rm -rf "backups/$dir"
else
  echo "restore: no $files — the database is back but the attachments are not" >&2
fi

# The dump replaced every table, so PostgREST's schema cache is describing
# tables that were dropped and recreated a second ago. Until it reloads, its
# answer to any query is PGRST205 "could not find the table in the schema
# cache" — which the file door reports as a failed lookup and the app shows as
# a 502 on a file that is sitting right there. migrate.sh does this on a normal
# start; a restore has to do it itself.
echo "restore: telling PostgREST the schema changed"
docker compose exec -T db psql -U postgres -d "$POSTGRES_DB" -q -c "NOTIFY pgrst, 'reload schema'"

echo "restore: starting the API again"
# files-api belongs here: a restore that leaves the file door down answers 502
# to every download, and the data looks lost when it is all there. It starts
# FIRST, and the proxy that fronts it starts after the door is healthy: a proxy
# that comes up while the door does not exist yet answers 502 for every request
# even once the door is listening.
docker compose start auth rest files-api
docker compose up -d --wait files-api || echo "restore: the file door did not report healthy — check files-api" >&2
docker compose start web
echo "restore: done — reload the page"
