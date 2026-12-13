#!/bin/sh
# One audit log, and the merge does not lose what the old one held.
#
#   PGHOST=... PGUSER=... sh tests/sql/audit-log.sh
#
# 068 backfills the business app's ns_audit_logs into ns_aud_activity and drops it.
# The property that matters is not that the table is gone: it is that every row it
# held is readable afterwards, with its actor, time and record, and that the
# migration refuses to drop a table it could not carry.
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_schema
DB=audit_log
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
cleanup() { psql -q -d postgres -c "drop database if exists $DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT

ORG=org_al; USR=00000000-0000-0000-0000-000000000001
# the schema is dumped after 068, so the old table is not in it: the gate builds it,
# which is also the honest shape of the case — a database that still has the old log
$PSQL >/dev/null <<'SQL'
CREATE TABLE IF NOT EXISTS public.ns_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_date timestamptz NOT NULL DEFAULT now(),
  updated_date timestamptz NOT NULL DEFAULT now(),
  created_by_user_id uuid,
  org_id text NOT NULL,
  actor_user_id uuid,
  actor_name text,
  action text NOT NULL,
  entity text,
  entity_id text,
  detail text,
  source text DEFAULT 'ui'
);
SQL
# a row in the old log, as the business app would have written it
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_audit_logs (id, created_by_user_id, org_id, actor_user_id, actor_name, action, entity, entity_id, detail, source)
VALUES ('11111111-1111-1111-1111-111111111111', '$USR'::uuid, '$ORG', '$USR'::uuid, 'سارة محمود', 'invoice.cancelled', 'invoice', 'inv_9', 'سبب الإلغاء: خطأ في العميل', 'ui');
SQL

fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails + 1)); fi; }

# 1. the migration carries the row across and removes the table
$PSQL -f docs/merge/port/068_one_audit_log.sql >/dev/null 2>&1
LEFT=$($PSQL -c "select to_regclass('public.ns_audit_logs') is null")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$LEFT" = "t" ]; then check 0 "the old log table is gone"; else check 1 "the old log table is gone"; fi

GOT=$($PSQL -c "select actor || '|' || kind || '|' || ref from public.ns_aud_activity where id = 'legacy_audit_11111111-1111-1111-1111-111111111111'")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$GOT" = "سارة محمود|invoice.cancelled|inv_9" ]; then check 0 "the row it held is readable in ns_aud_activity, with actor, action and record"; else check 1 "the row it held is readable in ns_aud_activity, with actor, action and record"; fi

DETAIL=$($PSQL -c "select text from public.ns_aud_activity where id = 'legacy_audit_11111111-1111-1111-1111-111111111111'")
case "$DETAIL" in *"سبب الإلغاء"*) ok=0;; *) ok=1;; esac
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$ok" -eq 0 ]; then check 0 "the detail survives, so the reason is not lost"; else check 1 "the detail survives, so the reason is not lost"; fi

# 2. re-running is a no-op rather than a duplicate
BEFORE=$($PSQL -c "select count(*) from public.ns_aud_activity")
$PSQL -f docs/merge/port/068_one_audit_log.sql >/dev/null 2>&1 || true
AFTER=$($PSQL -c "select count(*) from public.ns_aud_activity")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$BEFORE" = "$AFTER" ]; then check 0 "a second run copies nothing twice"; else check 1 "a second run copies nothing twice"; fi

# 3. and it refuses to drop a table it could not carry
$PSQL >/dev/null <<'SQL'
CREATE TABLE public.ns_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_date timestamptz NOT NULL DEFAULT now(),
  updated_date timestamptz NOT NULL DEFAULT now(),
  created_by_user_id uuid,
  org_id text NOT NULL,
  actor_user_id uuid,
  actor_name text,
  action text NOT NULL,
  entity text,
  entity_id text,
  detail text,
  source text DEFAULT 'ui'
);
INSERT INTO public.ns_audit_logs (org_id, action) VALUES ('org_al', 'kept');
SQL
# make the copy impossible for this row: a null id it cannot key
$PSQL >/dev/null -c "ALTER TABLE public.ns_audit_logs DROP CONSTRAINT ns_audit_logs_pkey; ALTER TABLE public.ns_audit_logs ALTER COLUMN id DROP NOT NULL; ALTER TABLE public.ns_audit_logs ALTER COLUMN id DROP DEFAULT; UPDATE public.ns_audit_logs SET id = NULL;"
if $PSQL -f docs/merge/port/068_one_audit_log.sql >/dev/null 2>&1; then refused=1; else refused=0; fi
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$refused" -eq 0 ]; then check 0 "a table it cannot fully carry is not dropped"; else check 1 "a table it cannot fully carry is not dropped"; fi

echo
if [ "$fails" -ne 0 ]; then echo "$fails check(s) failed"; exit 1; fi
echo "audit-log: all checks passed"
