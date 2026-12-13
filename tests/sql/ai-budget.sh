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

[ "$(take $A 2)" = "True" ]; check $? "first call of the day is allowed"
[ "$(take $A 2)" = "True" ]; check $? "second call is allowed"
[ "$(code $A 2)" = "budget_exhausted" ]; check $? "the third is refused with budget_exhausted"
[ "$(take $B 2)" = "True" ]; check $? "another company has its own budget"

# durability: the count is a row, not process state, so a fresh connection sees it
COUNT=$($PSQL -c "select calls from public.ns_ai_usage where org_id='$A'")
[ "$COUNT" = "2" ]; check $? "the day's count is stored, so a restart does not reset it"
[ "$(code $A 2)" = "budget_exhausted" ]; check $? "and a fresh session is still refused"

# a cap of 0 is no cap, which is what a local model wants
[ "$(take $A 0)" = "True" ]; check $? "no cap configured means the call is allowed"

# a caller cannot spend another company's budget: a user who is not a member of $B
OTHER=00000000-0000-0000-0000-000000000002
$PSQL >/dev/null -c "INSERT INTO auth.users (id, email) VALUES ('$OTHER','x@y.z') ON CONFLICT DO NOTHING"
CODE=$(psql -q -v ON_ERROR_STOP=1 -At -d $DB -c "select set_config('request.jwt.claim.sub', '$OTHER', false); select public.ns_ai_budget_take('$B', 5)::text" | tail -1 | python3 -c "import json,sys;print(json.load(sys.stdin).get('code',''))")
[ "$CODE" = "not_a_member" ]; check $? "a caller outside the company cannot spend its budget"

echo
if [ "$fails" -ne 0 ]; then echo "$fails check(s) failed"; exit 1; fi
echo "ai-budget: all checks passed"
