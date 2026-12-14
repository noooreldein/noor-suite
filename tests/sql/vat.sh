#!/bin/sh
# A document's net, VAT and total have to add up, and the database refuses one that does not.
#
#   PGHOST=... PGUSER=... sh tests/sql/vat.sh
#
# What this proves:
#   1. a document whose three figures add up is accepted;
#   2. one whose total is not net + VAT is refused, by the database, whatever the screen sent;
#   3. the refusal names the rule, so an operator can tell it from a typo;
#   4. an old row written before the columns existed still reads (the constraint is NOT VALID).
set -eu

. "$(dirname "$0")/_preflight.sh"
require_suite_schema

DB=vat_guard
PSQL="psql -q -v ON_ERROR_STOP=1 -At -d $DB"

psql -q -c "drop database if exists $DB" -c "create database $DB"
$PSQL >/dev/null <<'SQL'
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

cleanup() { psql -q -d postgres -c "drop database if exists $DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT

ORG=org_vat_test
fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails + 1)); fi; }

# 1. a document whose figures add up is accepted
$PSQL -c "INSERT INTO ns_invoice_docs (id, org_id, kind, doc_date, subtotal, vat, total, collected, status)
          VALUES ('inv_vat_ok', '$ORG', 'sale', '2026-12-13', 1000, 140, 1140, 0, 'unpaid')" >/dev/null
ok=$($PSQL -c "select count(*) from ns_invoice_docs where id = 'inv_vat_ok'")
[ "$ok" = "1" ] && check 0 "net 1,000 + VAT 140 = 1,140 is accepted" || check 1 "a correct document is accepted ($ok)"

# 2. a document whose total is not net + VAT is refused
err=$($PSQL -c "INSERT INTO ns_invoice_docs (id, org_id, kind, doc_date, subtotal, vat, total, collected, status)
          VALUES ('inv_vat_bad', '$ORG', 'sale', '2026-12-13', 1000, 140, 1200, 0, 'unpaid')" 2>&1 || true)
echo "$err" | grep -qi 'vat_adds_up' && check 0 "a document whose total is not net + VAT is refused" || check 1 "a document whose total is not net + VAT is refused ($err)"

# 3. the refusal names the rule
echo "$err" | grep -q 'ns_invoice_docs_vat_adds_up' && check 0 "the refusal names the constraint, not a generic error" || check 1 "the refusal names the constraint ($err)"

# 4. an update that breaks the sum is refused too, not only an insert
err=$($PSQL -c "UPDATE ns_invoice_docs SET total = 2000 WHERE id = 'inv_vat_ok'" 2>&1 || true)
echo "$err" | grep -qi 'vat_adds_up' && check 0 "editing a total out of agreement is refused" || check 1 "editing a total out of agreement is refused ($err)"

# 5. history is exempt: the constraint refuses new rows and leaves old ones alone
nv=$($PSQL -c "select count(*) from pg_constraint where conname = 'ns_invoice_docs_vat_adds_up' and not convalidated")
[ "$nv" = "1" ] && check 0 "the constraint is NOT VALID, so rows written before it are left readable" || check 1 "the constraint is NOT VALID ($nv)"

if [ "$fails" -ne 0 ]; then
  echo "vat: FAILED — $fails of 5" >&2
  exit 1
fi
echo "vat: OK — net + VAT = total is enforced on every new document, and history is exempt rather than rewritten"
