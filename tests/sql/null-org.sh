#!/bin/sh
# A write can never land without a company.
#
#   PGHOST=... PGUSER=... sh tests/sql/null-org.sh
#
# Why this exists: the workspace keeps the active company in one module variable, and
# if the company list fails to load that variable is null. Whether that is a clean
# failure or an ownerless row depends entirely on the database refusing it, so the
# refusal is tested rather than remembered from a probe.
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_schema
DB=null_org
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

. "$(dirname "$0")/_checks.sh"

# The refusal has to be the database's, so the attempt is made where a client would
# make it: the collection RPC with no company. A raise for some other reason would be
# a pass for the wrong reason, so the message is read too.
$PSQL >/dev/null <<'SQL'
CREATE TABLE probe (k text, v text);
DO $$ BEGIN
  BEGIN
    PERFORM public.ns_payment_save('{}'::jsonb, NULL, '[]'::jsonb);
    INSERT INTO probe VALUES ('rpc', 'accepted');
  EXCEPTION WHEN others THEN
    INSERT INTO probe VALUES ('rpc', sqlerrm);
  END;
END $$;
SQL
RPC=$($PSQL -c "select v from probe where k='rpc'")
if [ "$RPC" = "accepted" ]; then check 1 "collecting with no company is refused"; else check 0 "collecting with no company is refused"; fi
case "$RPC" in
  *"member of company"*) check 0 "the refusal says why: $RPC" ;;
  *) check 1 "the refusal says why (got: $RPC)" ;;
esac

# The tables a collection writes into cannot hold a row with no company, so even a
# client that skipped the RPC cannot leave an ownerless record behind.
for t in ns_invoice_docs ns_payments; do
  N=$($PSQL -c "select is_nullable from information_schema.columns where table_schema='public' and table_name='$t' and column_name='org_id'")
  if [ "$N" = "NO" ]; then check 0 "$t.org_id cannot be null"; else check 1 "$t.org_id cannot be null (is_nullable=$N)"; fi
done

# And the database refuses the row itself, not just the function that builds it.
$PSQL >/dev/null <<'SQL'
CREATE TABLE probe2 (k text, v text);
DO $$ BEGIN
  BEGIN
    INSERT INTO public.ns_payments (org_id) VALUES (NULL);
    INSERT INTO probe2 VALUES ('ins', 'accepted');
  EXCEPTION WHEN others THEN
    INSERT INTO probe2 VALUES ('ins', sqlerrm);
  END;
END $$;
SQL
INS=$($PSQL -c "select v from probe2 where k='ins'")
# The table refuses it through its own guard, which runs before the NOT NULL and says
# the company is the problem rather than a column. Either refusal is the right answer;
# what must never happen is 'accepted'.
case "$INS" in
  accepted) check 1 "a payment row with no company is refused by the table" ;;
  *company*) check 0 "a payment row with no company is refused by the table: $INS" ;;
  *) check 1 "a payment row with no company is refused by the table (got: $INS)" ;;
esac

finish "null org" "a write cannot land without a company"
