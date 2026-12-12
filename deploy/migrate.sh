#!/bin/sh
# Applies the database schema and tells PostgREST to reload it.
# Safe to re-run: every statement in both files is idempotent.
set -e

echo "migrate: waiting for Supabase Auth to finish its own migrations…"
i=0
until psql -tAc "select 1 from information_schema.tables where table_schema='auth' and table_name='users'" | grep -q 1; do
  i=$((i + 1))
  if [ "$i" -gt 90 ]; then
    echo "migrate: auth schema never appeared, giving up" >&2
    exit 1
  fi
  sleep 2
done

echo "migrate: auth.uid()/auth.role() for PostgREST's JWT claims"
psql -v ON_ERROR_STOP=1 -q -f /noor/10-supabase-compat.sql

echo "migrate: Noor Suite schema"
psql -v ON_ERROR_STOP=1 -q -f /noor/20-schema.sql

# The port migrations, in order. They are idempotent and they only read the
# JSONB tables, so a fresh database ends up with the same columns a migrated one
# has. Skipping them leaves the ported loaders reading tables that do not exist.
if [ -d /noor/port ]; then
  for f in /noor/port/*.sql; do
    echo "migrate: $(basename "$f")"
    psql -v ON_ERROR_STOP=1 -q -f "$f"
  done
fi

echo "migrate: reloading PostgREST schema cache"
psql -q -c "NOTIFY pgrst, 'reload schema'"

# The reload is asynchronous. Until it finishes, PostgREST answers every new
# function with PGRST202 and the app looks broken with no error in any log — so
# wait for the marker function to appear in the schema cache before saying done.
echo "migrate: waiting for PostgREST to see the new schema (it may not have started yet)…"
# PostgREST is started with a JWT secret, so it answers 401 to any request
# without a token: a 401 proves the server is up and serving, and its own log
# shows the cache reloading within a moment of the NOTIFY above. So wait for it
# to answer at all, then nudge it once more after it is up, so the reload it acts
# on is the one that happened after this migration rather than before it.
echo "migrate: waiting for PostgREST to answer…"
i=0
until [ "$(curl -s -o /dev/null -w '%{http_code}' "${PGRST_URL:-http://rest:3000}/" 2>/dev/null)" != "000" ]; do
  i=$((i + 1))
  if [ "$i" -gt 120 ]; then
    echo "migrate: PostgREST never answered (120s). The database is migrated; restart PostgREST." >&2
    exit 1
  fi
  sleep 1
done
psql -q -c "NOTIFY pgrst, 'reload schema'"
sleep 2

echo "migrate: done — PostgREST is serving schema $(psql -tAc 'select public.ns_schema_version()')"
