#!/bin/sh
# Two accounts in one company can never share a code — and the database is what says so.
#
#   PGHOST=... PGUSER=... sh tests/sql/account-code-unique.sh
#
# The journal keys its lines by account code (ns_journal_page builds one per line, and every
# report groups by it), so two accounts with the same code are added together in the trial
# balance and the report looks right. The only guard was a browser check in AccountingPage.
#
# Both directions are asserted, because a gate with one direction is a permission slip:
#   1. the index exists and refuses a duplicate inside one company;
#   2. the same code in a different company is accepted (the scope is the company, not the code);
#   3. the migration refuses to run at all when the data is already duplicated, and says which.
# Remove the index and check 1 fails; remove the pre-check and check 3 fails.
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_dump
DB=account_code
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
$PSQL -f docs/merge/port/078_account_code_and_branch_name_unique.sql >/dev/null
cleanup() { psql -q -d postgres -c "drop database if exists $DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT

. "$(dirname "$0")/_checks.sh"

# 1. the index is there at all
IDX=$($PSQL -c "select count(*) from pg_indexes where schemaname='public' and indexname='ns_led_accounts_org_code_key'")
if [ "$IDX" = "1" ]; then check 0 "the unique index on (org, code) exists"; else check 1 "the unique index on (org, code) exists"; fi

# 2. a duplicate inside one company is refused by the database, not by a screen
$PSQL >/dev/null <<'SQL'
INSERT INTO public.ns_led_accounts (id, org_id, code, name, acct_type) VALUES ('acc_1','org_a','1101','العملاء','asset');
INSERT INTO public.ns_led_accounts (id, org_id, code, name, acct_type) VALUES ('acc_2','org_b','1101','العملاء','asset');
SQL
if [ "$($PSQL -c "select count(*) from public.ns_led_accounts where code='1101'")" = "2" ]; then
  check 0 "the same code in two different companies is allowed — the scope is the company"
else
  check 1 "the same code in two different companies is allowed — the scope is the company"
fi

DUP=$(psql -q -At -d $DB -c "INSERT INTO public.ns_led_accounts (id, org_id, code, name, acct_type) VALUES ('acc_3','org_a','1101','العملاء','asset')" 2>&1 || true)
case "$DUP" in
  *23505*|*"duplicate key"*) check 0 "a second '1101' in the same company is refused (23505)" ;;
  *) check 1 "a second '1101' in the same company is refused (23505) — got: $(printf '%s' "$DUP" | head -1)" ;;
esac

# 3. the migration refuses to run on data that is already duplicated, and names it
psql -q -c "drop database if exists ${DB}_dirty" -c "create database ${DB}_dirty" >/dev/null
DP="psql -q -v ON_ERROR_STOP=1 -At -d ${DB}_dirty"
$DP >/dev/null <<'SQL'
CREATE SCHEMA IF NOT EXISTS auth;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
END $$;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE,
  encrypted_password text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
GRANT USAGE ON SCHEMA auth TO authenticated;
SQL
$DP -f deploy/db/10-supabase-compat.sql >/dev/null
# the dump carries the index; drop it so the dirty data can be written the way it exists in the wild
$DP -f docs/supabase-schema.sql >/dev/null
$DP -c "drop index public.ns_led_accounts_org_code_key" >/dev/null
$DP >/dev/null <<'SQL'
INSERT INTO public.ns_led_accounts (id, org_id, code, name, acct_type) VALUES
  ('acc_d1','org_dirty','1101','العملاء','asset'), ('acc_d2','org_dirty','1101','عملاء آخرون','asset');
SQL
DIRTY=$(psql -q -At -d ${DB}_dirty -v ON_ERROR_STOP=1 -f docs/merge/port/078_account_code_and_branch_name_unique.sql 2>&1 || true)
case "$DIRTY" in
  *"already shared"*) check 0 "the migration refuses to run on duplicated codes and names the count" ;;
  *) check 1 "the migration refuses to run on duplicated codes and names the count — got: $(printf '%s' "$DIRTY" | grep -i error | head -1)" ;;
esac
case "$DIRTY" in
  *"org_dirty"*) check 0 "and it names the company and the code, not just a count" ;;
  *) check 1 "and it names the company and the code, not just a count" ;;
esac
LEFT=$($DP -c "select count(*) from pg_indexes where indexname='ns_led_accounts_org_code_key'")
if [ "$LEFT" = "0" ]; then check 0 "and it created nothing: the index is absent after the refusal"; else check 1 "and it created nothing: the index is absent after the refusal"; fi
psql -q -d postgres -c "drop database if exists ${DB}_dirty" >/dev/null 2>&1 || true

echo
if [ "$fails" -ne 0 ]; then echo "$fails check(s) failed"; exit 1; fi
echo "account-code-unique: all checks passed"
