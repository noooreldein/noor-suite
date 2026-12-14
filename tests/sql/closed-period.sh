#!/bin/sh
# A closed period refuses a posting, and reopening it is a recorded act.
#
#   PGHOST=... PGUSER=... sh tests/sql/closed-period.sh
#
# The point of a period close is that a figure does not change after it has been used.
# So this proves the refusal from the write path rather than from a screen: a journal
# entry dated into a closed month is refused by the trigger, one dated into an open
# month goes in, and after a reopen the same closed month accepts again — with the row
# still saying who closed it and who reopened it.
#
# It also proves the refusal is not a blanket: if the trigger refused everything, the
# open-month case below would fail.
set -eu

. "$(dirname "$0")/_preflight.sh"
require_suite_schema

ORG=org_period_test
DB=period_guard
PSQL="psql -q -v ON_ERROR_STOP=1 -At -d $DB"

# Its own database, built from the dump plus the migrations, so the test does not
# depend on whatever happens to be installed where it runs.
psql -q -c "drop database if exists $DB" -c "create database $DB"
$PSQL <<'SQL' >/dev/null
CREATE SCHEMA IF NOT EXISTS auth;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE TABLE IF NOT EXISTS auth.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE,
  encrypted_password text,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
SQL
$PSQL -f deploy/db/10-supabase-compat.sql >/dev/null
$PSQL -f docs/supabase-schema.sql >/dev/null

cleanup() {
  psql -q -d postgres -c "drop database if exists $DB" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fails=0
check() { # check <ok:0|1> <label>
  if [ "$1" -eq 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails + 1)); fi
}

# 1. close a month
$PSQL -c "select public.ns_period_close('2026-11', null, '$ORG', 'المحاسب')" >/dev/null 2>&1
closed=$($PSQL -c "select count(*) from ns_closed_periods where org_id = '$ORG' and period = '2026-11' and reopened_at is null")
[ "$closed" = "1" ] && check 0 "closing November records an open close" || check 1 "closing November records an open close"

# 2. a posting into the closed month is refused, and the refusal says which period
err=$($PSQL -c "insert into ns_journal_entries (id, org_id, entry_date, note) values ('jt_closed', '$ORG', '2026-11-15', 'late')" 2>&1 || true)
echo "$err" | grep -q '2026-11 is closed' && check 0 "a posting into the closed month is refused, naming the period" \
  || check 1 "a posting into the closed month is refused, naming the period"

# 3. the refusal is not a blanket: an open month accepts
$PSQL -c "insert into ns_journal_entries (id, org_id, entry_date, note) values ('jt_open', '$ORG', '2026-12-15', 'december')" >/dev/null 2>&1 \
  && check 0 "a posting into an open month is accepted" || check 1 "a posting into an open month is accepted"

# 4. reopening is recorded, and it reopens only that month
$PSQL -c "select public.ns_period_reopen('2026-11', null, '$ORG', 'المدير')" >/dev/null 2>&1
row=$($PSQL -c "select closed_by_name || '|' || coalesce(reopened_by_name, '-') || '|' || (reopened_at is not null) from ns_closed_periods where org_id = '$ORG' and period = '2026-11'")
[ "$row" = "المحاسب|المدير|true" ] && check 0 "the period keeps who closed it and who reopened it ($row)" \
  || check 1 "the period keeps who closed it and who reopened it ($row)"

# 5. after the reopen the same month accepts, which is the whole reason reopening exists
$PSQL -c "insert into ns_journal_entries (id, org_id, entry_date, note) values ('jt_reopened', '$ORG', '2026-11-16', 'after reopen')" >/dev/null 2>&1 \
  && check 0 "the reopened month accepts the correction" || check 1 "the reopened month accepts the correction"

# 6. reopening a period that is not closed is refused rather than silently doing nothing
err=$($PSQL -c "select public.ns_period_reopen('2026-10', null, '$ORG', 'المدير')" 2>&1 || true)
echo "$err" | grep -q 'is not closed' && check 0 "reopening a month that was never closed is refused" \
  || check 1 "reopening a month that was never closed is refused"

if [ "$fails" -ne 0 ]; then
  echo "closed-period: FAILED — $fails of 6" >&2
  exit 1
fi
echo "closed-period: OK — a closed month refuses a posting, reopening is recorded, and an open month still accepts"
