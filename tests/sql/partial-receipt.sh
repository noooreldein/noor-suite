#!/bin/sh
# Receiving part of an order receives part of it.
#
#   PGHOST=... PGUSER=... sh tests/sql/partial-receipt.sh
#
# What this proves:
#   1. receiving 4 of 10 leaves the line at 4 received and 6 outstanding;
#   2. the order reads partially received — derived from its lines, not typed;
#   3. receiving more than the outstanding quantity is refused;
#   4. the second receipt brings it to 10 and the order reads received;
#   5. each receipt is its own row, so two deliveries are two facts.
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_dump
DB=partial_receipt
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

ORG=org_partial
USR=00000000-0000-0000-0000-000000000001
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES ('$ORG','شركة','$USR'::uuid) ON CONFLICT DO NOTHING;
-- the caller has to belong to the company: the receipt function refuses a stranger, and the
-- gate proves both halves of that
INSERT INTO public.ns_members (id, org_id, user_id, role) VALUES ('mem_partial','$ORG','$USR'::uuid,'owner') ON CONFLICT DO NOTHING;
-- the session speaks as that user, the way a signed-in request does
SELECT set_config('request.jwt.claim.sub', '$USR', false);
SELECT set_config('request.jwt.claims', json_build_object('sub','$USR')::text, false);
INSERT INTO public.ns_purchase_order_docs (id, org_id, user_id, order_no, ordered_on, expected_on, total, status)
VALUES ('po_partial','$ORG','$USR'::uuid,'PO-9','2026-12-01','2026-12-05',1140,'ordered');
INSERT INTO public.ns_purchase_order_lines (id, org_id, order_id, position, product_id, name, qty, cost, base_qty)
VALUES ('11111111-2222-3333-4444-555555555555','$ORG','po_partial',0,NULL,'صنف',10,100,10);
SQL

fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails + 1)); fi; }

out=$($PSQL -c "do \$\$ begin perform set_config('request.jwt.claim.sub', '$USR', false); end \$\$; select public.ns_purchase_receipt_save(jsonb_build_object(
  'id','rcv_1','orderId','po_partial','date','2026-12-10','receivedByName','مريم',
  'lines', jsonb_build_array(jsonb_build_object('orderLineId','11111111-2222-3333-4444-555555555555','qty',4))), '$ORG')")
echo "$out" | grep -q '"status": "partially_received"' && check 0 "4 of 10 reads partially received ($out)" || check 1 "4 of 10 reads partially received ($out)"

recv=$($PSQL -c "select received_qty from public.ns_purchase_order_lines where order_id='po_partial'")
[ "$(echo "$recv" | cut -d. -f1)" = "4" ] && check 0 "the line records 4 received" || check 1 "the line records 4 received ($recv)"

st=$($PSQL -c "select status from public.ns_purchase_order_docs where id='po_partial'")
[ "$st" = "partially_received" ] && check 0 "the order status follows its lines, not the caller" || check 1 "the order status follows its lines ($st)"

err=$($PSQL -c "do \$\$ begin perform set_config('request.jwt.claim.sub', '$USR', false); end \$\$; select public.ns_purchase_receipt_save(jsonb_build_object(
  'id','rcv_over','orderId','po_partial','date','2026-12-11',
  'lines', jsonb_build_array(jsonb_build_object('orderLineId','11111111-2222-3333-4444-555555555555','qty',7))), '$ORG')" 2>&1 || true)
echo "$err" | grep -q 'exceeds the' && check 0 "receiving 7 of the 6 outstanding is refused" || check 1 "receiving more than outstanding is refused ($err)"

$PSQL -c "do \$\$ begin perform set_config('request.jwt.claim.sub', '$USR', false); end \$\$; select public.ns_purchase_receipt_save(jsonb_build_object(
  'id','rcv_2','orderId','po_partial','date','2026-12-12',
  'lines', jsonb_build_array(jsonb_build_object('orderLineId','11111111-2222-3333-4444-555555555555','qty',6))), '$ORG')" >/dev/null

st=$($PSQL -c "select status from public.ns_purchase_order_docs where id='po_partial'")
[ "$st" = "received" ] && check 0 "the second receipt completes the order" || check 1 "the second receipt completes the order ($st)"

n=$($PSQL -c "select count(*) from public.ns_purchase_receipts where order_id='po_partial'")
[ "$n" = "2" ] && check 0 "two deliveries are two receipt records" || check 1 "two deliveries are two receipt records ($n)"

sum=$($PSQL -c "select sum(qty) from public.ns_purchase_receipt_lines where receipt_id in ('rcv_1','rcv_2')")
[ "$(echo "$sum" | cut -d. -f1)" = "10" ] && check 0 "the receipt lines add up to what was received" || check 1 "the receipt lines add up to what was received ($sum)"

err=$($PSQL -c "do \$\$ begin perform set_config('request.jwt.claim.sub', '$USR', false); end \$\$; select public.ns_purchase_receipt_save(jsonb_build_object('id','rcv_x','orderId','po_partial','date','2026-12-13','lines','[]'::jsonb), 'org_not_mine')" 2>&1 || true)
echo "$err" | grep -q 'not a member' && check 0 "a receipt for a company the caller does not belong to is refused" || check 1 "a receipt for a stranger's company is refused ($err)"

if [ "$fails" -ne 0 ]; then echo "partial-receipt: FAILED — $fails of 8" >&2; exit 1; fi
echo "partial-receipt: OK — a receipt is its own record, the line carries what arrived, and the status follows the lines"
