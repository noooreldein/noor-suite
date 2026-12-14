#!/bin/sh
# A return is its own document, and the server decides how much can go back.
#
#   PGHOST=... PGUSER=... sh tests/sql/purchase-return.sh
#
# The property that matters is not that a return saves: it is that the quantity is checked
# against the server's received quantity under a lock, so two devices returning seven of a
# line of ten cannot both succeed.
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_dump
DB=purchase_return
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

ORG=org_ret
USR=00000000-0000-0000-0000-000000000001
LINE=44444444-4444-4444-4444-444444444444
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES ('$ORG','شركة','$USR'::uuid) ON CONFLICT DO NOTHING;
INSERT INTO public.ns_members (id, org_id, user_id, role) VALUES ('mem_ret','$ORG','$USR'::uuid,'owner') ON CONFLICT DO NOTHING;
INSERT INTO public.ns_purchase_order_docs (id, org_id, user_id, order_no, ordered_on, expected_on, total, status)
VALUES ('po_ret','$ORG','$USR'::uuid,'PO-R','2026-12-01','2026-12-05',1140,'ordered');
INSERT INTO public.ns_purchase_order_lines (id, org_id, order_id, position, product_id, name, qty, cost, base_qty, received_qty)
VALUES ('$LINE','$ORG','po_ret',0,NULL,'صنف',10,100,10,10);
UPDATE public.ns_purchase_order_docs SET status = 'received' WHERE id = 'po_ret';
SQL

AS="do \$\$ begin perform set_config('request.jwt.claim.sub', '$USR', false); end \$\$;"
fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails + 1)); fi; }

# 1. three back of ten
out=$($PSQL -c "$AS select public.ns_purchase_return_save(jsonb_build_object('id','ret_1','orderId','po_ret','date','2026-12-12','lines',jsonb_build_array(jsonb_build_object('orderLineId','$LINE','qty',3))), '$ORG')")
echo "$out" | grep -q '"status": "partially_received"' && check 0 "3 of 10 returned reads partially received" || check 1 "3 of 10 returned reads partially received ($out)"

recv=$($PSQL -c "select received_qty from public.ns_purchase_order_lines where order_id='po_ret'")
[ "$(echo "$recv" | cut -d. -f1)" = "7" ] && check 0 "the line now holds 7 received" || check 1 "the line now holds 7 received ($recv)"

# 2. a second device trying to return 8 of what it thinks is 10 is refused by the server's number
err=$($PSQL -c "$AS select public.ns_purchase_return_save(jsonb_build_object('id','ret_2','orderId','po_ret','date','2026-12-12','lines',jsonb_build_array(jsonb_build_object('orderLineId','$LINE','qty',8))), '$ORG')" 2>&1 || true)
echo "$err" | grep -q 'exceeds the' && check 0 "returning 8 when only 7 is received is refused" || check 1 "returning more than received is refused ($err)"

# 3. two returns of seven each: the first wins, the second is refused
$PSQL -c "$AS select public.ns_purchase_return_save(jsonb_build_object('id','ret_3','orderId','po_ret','date','2026-12-13','lines',jsonb_build_array(jsonb_build_object('orderLineId','$LINE','qty',7))), '$ORG')" >/dev/null
err=$($PSQL -c "$AS select public.ns_purchase_return_save(jsonb_build_object('id','ret_4','orderId','po_ret','date','2026-12-13','lines',jsonb_build_array(jsonb_build_object('orderLineId','$LINE','qty',7))), '$ORG')" 2>&1 || true)
echo "$err" | grep -q 'exceeds the' && check 0 "a second return of 7 after the first is refused" || check 1 "a second return of 7 is refused ($err)"

# 4. a zero line is not a return
err=$($PSQL -c "$AS select public.ns_purchase_return_save(jsonb_build_object('id','ret_5','orderId','po_ret','date','2026-12-14','lines',jsonb_build_array(jsonb_build_object('orderLineId','$LINE','qty',0))), '$ORG')" 2>&1 || true)
echo "$err" | grep -q 'above zero' && check 0 "a return line of zero is refused" || check 1 "a return line of zero is refused ($err)"

# 5. a stranger cannot return against a company they do not belong to
err=$($PSQL -c "$AS select public.ns_purchase_return_save(jsonb_build_object('id','ret_6','orderId','po_ret','date','2026-12-14','lines','[]'::jsonb), 'org_not_mine')" 2>&1 || true)
echo "$err" | grep -q 'not a member' && check 0 "a stranger is refused" || check 1 "a stranger is refused ($err)"

# 6. the order reads ordered again once everything has gone back
st=$($PSQL -c "select status from public.ns_purchase_order_docs where id='po_ret'")
[ "$st" = "ordered" ] && check 0 "with everything returned the order is open again, not received" || check 1 "the order is open again ($st)"

# 7. the same return sent twice writes one document — a retry is safe
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_purchase_order_lines (id, org_id, order_id, position, product_id, name, qty, cost, base_qty, received_qty)
VALUES ('55555555-5555-5555-5555-555555555555','$ORG','po_ret',1,NULL,'صنف تاني',5,100,5,5);
SQL
first=$($PSQL -c "$AS select public.ns_purchase_return_save(jsonb_build_object('id','ret_dup','orderId','po_ret','date','2026-12-15','lines',jsonb_build_array(jsonb_build_object('orderLineId','55555555-5555-5555-5555-555555555555','qty',2))), '$ORG')")
second=$($PSQL -c "$AS select public.ns_purchase_return_save(jsonb_build_object('id','ret_dup','orderId','po_ret','date','2026-12-15','lines',jsonb_build_array(jsonb_build_object('orderLineId','55555555-5555-5555-5555-555555555555','qty',2))), '$ORG')")
echo "$second" | grep -q '"duplicate": true' && check 0 "a retried return answers as a duplicate instead of returning twice" || check 1 "a retried return is a duplicate ($second)"
n=$($PSQL -c "select count(*) from public.ns_purchase_returns where id='ret_dup'")
[ "$n" = "1" ] && check 0 "the retry wrote one document" || check 1 "the retry wrote one document ($n)"
recv2=$($PSQL -c "select received_qty from public.ns_purchase_order_lines where id='55555555-5555-5555-5555-555555555555'")
[ "$(echo "$recv2" | cut -d. -f1)" = "3" ] && check 0 "the retry took the stock out once, not twice" || check 1 "the retry took the stock out once ($recv2)"

if [ "$fails" -ne 0 ]; then echo "purchase-return: FAILED — $fails of 9" >&2; exit 1; fi
echo "purchase-return: OK — returns are their own document, bounded by what the server says arrived"
