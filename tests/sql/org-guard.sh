#!/bin/sh
# A definer function carries the policy's own question.
#
#   PGHOST=... PGUSER=... sh tests/sql/org-guard.sh
#
# Eleven functions take a company id and run as their owner, which bypasses the row policies.
# They were safe only because nobody granted them. This proves the guard that makes them safe on
# their own: a signed-in caller acting on their own company passes, a signed-in caller naming
# someone else's is refused, and the owner with no session still works across companies.
set -eu
. "$(dirname "$0")/_preflight.sh"
DB=org_guard
PSQL="psql -q -v ON_ERROR_STOP=1 -At -d $DB"
# the refusal is the expected outcome, so that one call must not stop the script
PSQL_SOFT="psql -q -At -d $DB"
psql -q -c "drop database if exists $DB" -c "create database $DB"
$PSQL >/dev/null <<'SQL'
CREATE SCHEMA IF NOT EXISTS auth;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE);
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
SQL
$PSQL -f deploy/db/10-supabase-compat.sql >/dev/null
$PSQL -f docs/supabase-schema.sql >/dev/null
cleanup() { psql -q -d postgres -c "drop database if exists $DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT
. "$(dirname "$0")/_checks.sh"

# the compat layer reads the caller from the request's JWT claims, which is how PostgREST passes
# a session; setting them here is the same thing a request does
SETUSER="select set_config('request.jwt.claims', '{\"sub\":\"11111111-1111-1111-1111-111111111111\"}', false)"

$PSQL >/dev/null <<'SQL'
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES
  ('org_g_mine', 'شركتي', '11111111-1111-1111-1111-111111111111'),
  ('org_g_other', 'شركة تانية', '22222222-2222-2222-2222-222222222222');
INSERT INTO public.ns_members (id, org_id, user_id, role) VALUES
  ('mem_g1', 'org_g_mine', '11111111-1111-1111-1111-111111111111', 'owner');
SQL

# own company: the guard lets it through (whatever else the function decides)
OWN=$($PSQL <<SQL
$SETUSER;
SELECT coalesce((public.ns_invoice_outstanding('org_g_mine','inv_x',100))::text, 'null');
SQL
)
case "$OWN" in
  *"not a member"*) check 1 "a member acting on their own company is not refused" ;;
  *) check 0 "a member acting on their own company is not refused" ;;
esac

# someone else's company: refused, and the message says which
OTHER=$($PSQL_SOFT <<SQL 2>&1
$SETUSER;
SELECT public.ns_invoice_outstanding('org_g_other','inv_x',100)::text;
SQL
)
case "$OTHER" in
  *"not a member of company org_g_other"*) check 0 "a member naming another company is refused with its name" ;;
  *) check 1 "a member naming another company is refused with its name (got: $OTHER)" ;;
esac

# no session (the scheduler, the owner): allowed across companies
NOSESSION=$($PSQL -c "select public.ns_invoice_outstanding('org_g_other','inv_x',100)::text" 2>&1 | tail -1)
case "$NOSESSION" in
  *"not a member"*) check 1 "the owner with no session is not restricted" ;;
  *) check 0 "the owner with no session is not restricted" ;;
esac

# and the write path the app actually uses: a member saving an invoice into their own company is
# not stopped by the guard (whether the row is valid is a different question, and this only
# asserts the guard is not the thing refusing it)
SAVE=$($PSQL_SOFT <<SQL 2>&1
$SETUSER;
SELECT public.ns_invoice_save('{"id":"inv_g1","kind":"sale","total":100}'::jsonb, '11111111-1111-1111-1111-111111111111'::uuid, 'org_g_mine')::text;
SQL
)
case "$SAVE" in
  *"not a member"*) check 1 "a member saving into their own company is not refused by the guard" ;;
  *) check 0 "a member saving into their own company is not refused by the guard" ;;
esac

SAVE_OTHER=$($PSQL_SOFT <<SQL 2>&1
$SETUSER;
SELECT public.ns_invoice_save('{"id":"inv_g2","kind":"sale","total":100}'::jsonb, '11111111-1111-1111-1111-111111111111'::uuid, 'org_g_other')::text;
SQL
)
case "$SAVE_OTHER" in
  *"not a member of company org_g_other"*) check 0 "a member saving into another company is refused with its name" ;;
  *) check 1 "a member saving into another company is refused with its name (got: $SAVE_OTHER)" ;;
esac

finish "org guard" "a definer function carries the policy's own question"
