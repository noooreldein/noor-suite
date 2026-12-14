#!/bin/sh
# Regenerate docs/supabase-schema.sql from the migrations.
#
#   PGPASSWORD=... PGHOST=... PGUSER=... sh scripts/regen-schema.sh
#
# The order matters and it used to be hand-rolled, which is how a half-applied schema
# read as a whole one: the dump references auth.uid() from its first policy, so the auth
# schema and the compatibility helpers must exist before it is applied, and every psql
# call here stops on the first error rather than carrying on. A build step whose default
# is to continue is a build step that manufactures confidence.
set -eu
cd "$(dirname "$0")/.."
DB=${DB:-regen_schema}
PSQL="psql -q -v ON_ERROR_STOP=1 -At -d $DB"

psql -q -c "drop database if exists $DB" -c "create database $DB"
$PSQL >/dev/null <<'SQL'
CREATE SCHEMA IF NOT EXISTS auth;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE,
  encrypted_password text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
SQL
$PSQL -f deploy/db/10-supabase-compat.sql >/dev/null
$PSQL -f docs/supabase-schema.sql >/dev/null
for f in docs/merge/port/*.sql; do
  case "$f" in *repair*) continue;; esac
  $PSQL -f "$f" >/dev/null
done

# the checks that catch a half-built database before it becomes a dump
POLICIES=$($PSQL -c "select count(*) from pg_policies where schemaname='public'")
[ "$POLICIES" -gt 50 ] || { echo "regen: only $POLICIES policies — the apply stopped early" >&2; exit 1; }
NOMEMBER=$($PSQL -c "select count(*) from pg_policies where tablename='ns_members'")
[ "$NOMEMBER" -gt 0 ] || { echo "regen: ns_members has no policy — the apply stopped before the policies" >&2; exit 1; }

git show HEAD:docs/supabase-schema.sql | head -20 > /tmp/regen-head.txt
# pg_dump 14 writes one `ALTER TABLE ... ALTER COLUMN x SET (pg_attver=N)` line per column,
# where N is a per-database attribute version. It is a dump-time hint, not schema: dropping it
# changes nothing about a restore, and keeping it made every regen on a different server a
# 900-line diff in which a real schema change could not be seen. Stripped here rather than
# remembered by hand, so the file is byte-stable across servers and the next real change is
# the only thing in the diff.
pg_dump --schema-only --no-owner --no-comments --schema=public -d "$DB" \
  | grep -vE '^\\(un)?restrict|^CREATE SCHEMA|^ALTER SCHEMA|^COMMENT ON SCHEMA|pg_attver=' > /tmp/regen-body.sql
cat /tmp/regen-head.txt /tmp/regen-body.sql > docs/supabase-schema.sql
psql -q -d postgres -c "drop database if exists $DB" >/dev/null
echo "regen: docs/supabase-schema.sql rebuilt — $(wc -l < docs/supabase-schema.sql) lines, $POLICIES policies"
