#!/bin/sh
# A shift's sales total is its sales, not its sales plus its refunds.
#
#   PGHOST=... PGUSER=... sh tests/sql/shift-nets-returns.sh
#
# The defect this gate exists for: a shift holding one sale of 1,000 and one refund of 250
# reported «إجمالي مبيعات الوردية 1,250» on the same screen as a drawer that was right, and
# wrote 1,250 into the permanent shift record at close. The refund is a document with a
# positive total, and the total was a plain SUM over the shift's documents.
#
# Both directions are asserted: the net must be 750, and it must not be the gross 1,250.
# A gate that only checked the drawer would have passed the whole time.
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_dump
DB=shift_nets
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
  encrypted_password text, raw_material jsonb DEFAULT '{}'::jsonb,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
SQL
$PSQL -f deploy/db/10-supabase-compat.sql >/dev/null
$PSQL -f docs/supabase-schema.sql >/dev/null
$PSQL -f docs/merge/port/077_shift_totals_net_of_returns.sql >/dev/null
cleanup() { psql -q -d postgres -c "drop database if exists $DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT

ORG=org_sn
USR=00000000-0000-0000-0000-000000000002
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES ('$ORG','شركة','$USR'::uuid);
INSERT INTO public.ns_members (id, org_id, user_id, role) VALUES ('mem_sn','$ORG','$USR'::uuid,'owner');
INSERT INTO public.ns_shifts (id, org_id, user_id, data)
VALUES ('shf_1','$ORG','$USR'::uuid, jsonb_build_object('openedAt','2026-12-14T09:00:00Z','openingCash',500,'closedAt',null));
INSERT INTO public.ns_invoice_docs (id, org_id, user_id, kind, doc_no, doc_date, subtotal, vat, total, collected, status, shift_id, payment_method)
VALUES ('inv_sale','$ORG','$USR'::uuid,'sale','INV-1','2026-12-14',1000,0,1000,1000,'paid','shf_1','cash'),
       ('inv_ret','$ORG','$USR'::uuid,'return','RET-1','2026-12-14',250,0,250,-250,'paid','shf_1','cash'),
       ('inv_card','$ORG','$USR'::uuid,'sale','INV-2','2026-12-14',300,0,300,300,'paid','shf_1','card');
SQL

. "$(dirname "$0")/_checks.sh"

AS="do \$\$ begin perform set_config('request.jwt.claim.sub', '$USR', false); end \$\$;"
TOT=$($PSQL -c "$AS select public.ns_shift_totals('shf_1')::text")
num() { printf '%s' "$TOT" | python3 -c "import json,sys;d=json.load(sys.stdin);print(('%.2f'%float(d.get('$1') or 0)))"; }

if [ "$(num total)" = "1050.00" ]; then check 0 "the shift's sales total nets the refund: 1,000 + 300 − 250 = 1,050"; else check 1 "the shift's sales total nets the refund: 1,000 + 300 − 250 = 1,050 (got $(num total))"; fi
if [ "$(num total)" != "1550.00" ]; then check 0 "the total is not the gross of its documents (that read 1,550 and counted the refund as a sale)"; else check 1 "the total is not the gross of its documents (that read 1,550 and counted the refund as a sale)"; fi
if [ "$(num cash)" = "750.00" ]; then check 0 "the drawer is unaffected by the fix: 1,000 cash in, 250 refunded"; else check 1 "the drawer is unaffected by the fix: 1,000 cash in, 250 refunded (got $(num cash))"; fi
if [ "$(num count)" = "3.00" ]; then check 0 "the count is still the number of documents the shift holds"; else check 1 "the count is still the number of documents the shift holds (got $(num count))"; fi

# the close writes the same total into the permanent record, and the drawer's expected cash
CLOSE=$($PSQL -c "$AS select public.ns_shift_close('shf_1', 1300)::text")
cnum() { printf '%s' "$CLOSE" | python3 -c "import json,sys;d=json.load(sys.stdin);print(('%.2f'%float(d.get('$1') or 0)))"; }
if [ "$(cnum sales_total)" = "1050.00" ]; then check 0 "the close records the same net total the screen showed"; else check 1 "the close records the same net total the screen showed (got $(cnum sales_total))"; fi
if [ "$(cnum expected_cash)" = "1250.00" ]; then check 0 "the expected drawer is the float plus the net cash: 500 + 750"; else check 1 "the expected drawer is the float plus the net cash: 500 + 750 (got $(cnum expected_cash))"; fi
if [ "$(cnum diff)" = "50.00" ]; then check 0 "a counted drawer of 1,300 leaves a 50 overage, not a 250 one"; else check 1 "a counted drawer of 1,300 leaves a 50 overage, not a 250 one (got $(cnum diff))"; fi
STORED=$($PSQL -c "select (data->>'salesTotal') from public.ns_shifts where id='shf_1'")
if [ "$STORED" = "1050.00" ]; then check 0 "the stored shift record carries the net total"; else check 1 "the stored shift record carries the net total (got $STORED)"; fi

echo
if [ "$fails" -ne 0 ]; then echo "$fails check(s) failed"; exit 1; fi
echo "shift-nets-returns: all checks passed"
