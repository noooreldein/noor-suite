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

echo "migrate: reloading PostgREST schema cache"
psql -q -c "NOTIFY pgrst, 'reload schema'"

echo "migrate: done"
