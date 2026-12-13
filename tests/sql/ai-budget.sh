#!/bin/sh
# A cap we hold. The count lives in the database, so a restart of the runner does not
# reset it, and it is taken atomically before the call rather than counted after it.
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_schema
DB=ai_budget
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
$PSQL -f docs/merge/port/067_ai_budget.sql >/dev/null
cleanup() { psql -q -d postgres -c "drop database if exists $DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT

A=org_a; B=org_b; USR=00000000-0000-0000-0000-000000000001
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES ('$A','أ','$USR'::uuid), ('$B','ب','$USR'::uuid);
INSERT INTO public.ns_members (id, org_id, user_id, role) VALUES ('m_a','$A','$USR'::uuid,'owner'), ('m_b','$B','$USR'::uuid,'owner');
SQL
AS="select set_config('request.jwt.claim.sub', '$USR', false);"
take() { $PSQL -c "$AS select public.ns_ai_budget_take('$1', $2)::text" | python3 -c "import json,sys;print(json.load(sys.stdin)['ok'])"; }
code() { $PSQL -c "$AS select public.ns_ai_budget_take('$1', $2)::text" | python3 -c "import json,sys;print(json.load(sys.stdin).get('code',''))"; }
fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails + 1)); fi; }

# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(take $A 2)" = "True" ]; then check 0 "first call of the day is allowed"; else check 1 "first call of the day is allowed"; fi
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(take $A 2)" = "True" ]; then check 0 "second call is allowed"; else check 1 "second call is allowed"; fi
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(code $A 2)" = "budget_exhausted" ]; then check 0 "the third is refused with budget_exhausted"; else check 1 "the third is refused with budget_exhausted"; fi
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(take $B 2)" = "True" ]; then check 0 "another company has its own budget"; else check 1 "another company has its own budget"; fi

# durability: the count is a row, not process state, so a fresh connection sees it
COUNT=$($PSQL -c "select calls from public.ns_ai_usage where org_id='$A'")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$COUNT" = "2" ]; then check 0 "the day's count is stored, so a restart does not reset it"; else check 1 "the day's count is stored, so a restart does not reset it"; fi
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(code $A 2)" = "budget_exhausted" ]; then check 0 "and a fresh session is still refused"; else check 1 "and a fresh session is still refused"; fi

# a cap of 0 is no cap, which is what a local model wants
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(take $A 0)" = "True" ]; then check 0 "no cap configured means the call is allowed"; else check 1 "no cap configured means the call is allowed"; fi

# a caller cannot spend another company's budget: a user who is not a member of $B
OTHER=00000000-0000-0000-0000-000000000002
$PSQL >/dev/null -c "INSERT INTO auth.users (id, email) VALUES ('$OTHER','x@y.z') ON CONFLICT DO NOTHING"
CODE=$(psql -q -v ON_ERROR_STOP=1 -At -d $DB -c "select set_config('request.jwt.claim.sub', '$OTHER', false); select public.ns_ai_budget_take('$B', 5)::text" | tail -1 | python3 -c "import json,sys;print(json.load(sys.stdin).get('code',''))")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$CODE" = "not_a_member" ]; then check 0 "a caller outside the company cannot spend its budget"; else check 1 "a caller outside the company cannot spend its budget"; fi

echo
if [ "$fails" -ne 0 ]; then echo "$fails check(s) failed"; exit 1; fi
echo "ai-budget: all checks passed"
