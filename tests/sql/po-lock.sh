#!/bin/sh
# A received purchase order's money and quantities do not move; its status may.
#
#   PGHOST=... PGUSER=... sh tests/sql/po-lock.sh
#
# The numbers live in two tables, so the rule has two triggers and this gate tests both.
# The first version of the migration watched only the document and passed its own total
# check while a line's quantity could still be edited — the line assertion below is what
# caught that.
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_schema
DB=po_lock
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

ORG=org_po_lock
USR=00000000-0000-0000-0000-000000000001
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES ('$ORG','شركة','$USR'::uuid) ON CONFLICT DO NOTHING;
INSERT INTO public.ns_purchase_order_docs (id, org_id, user_id, order_no, supplier_id, ordered_on, expected_on, total, status)
VALUES ('po_lock_1','$ORG','$USR'::uuid,'PO-1',NULL,'2026-12-01','2026-12-05',1140,'ordered'),
       ('po_lock_2','$ORG','$USR'::uuid,'PO-2',NULL,'2026-12-02','2026-12-06',500,'ordered');
INSERT INTO public.ns_purchase_order_lines (id, org_id, order_id, position, product_id, name, qty, cost, base_qty)
VALUES ('11111111-1111-1111-1111-111111111111','$ORG','po_lock_1',0,NULL,'صنف',10,100,10),
       ('22222222-2222-2222-2222-222222222222','$ORG','po_lock_2',0,NULL,'صنف',5,100,5);
-- receive it the way the app does: lines first, then the status moves
UPDATE public.ns_purchase_order_docs SET status = 'received' WHERE id = 'po_lock_1';
SQL

fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails + 1)); fi; }

err=$($PSQL -c "UPDATE public.ns_purchase_order_docs SET total = 2000 WHERE id='po_lock_1'" 2>&1 || true)
echo "$err" | grep -q 'is received' && check 0 "the total of a received order cannot be edited" || check 1 "the total of a received order cannot be edited ($err)"

err=$($PSQL -c "UPDATE public.ns_purchase_order_lines SET qty = 8 WHERE order_id='po_lock_1'" 2>&1 || true)
echo "$err" | grep -q 'cannot change after it posted' && check 0 "a received line's quantity cannot be edited" || check 1 "a received line's quantity cannot be edited ($err)"

err=$($PSQL -c "UPDATE public.ns_purchase_order_lines SET cost = 90 WHERE order_id='po_lock_1'" 2>&1 || true)
echo "$err" | grep -q 'cannot change after it posted' && check 0 "a received line's price cannot be edited" || check 1 "a received line's price cannot be edited ($err)"

err=$($PSQL -c "DELETE FROM public.ns_purchase_order_lines WHERE order_id='po_lock_1'" 2>&1 || true)
echo "$err" | grep -q 'cannot be removed' && check 0 "a received order's line cannot be removed" || check 1 "a received order's line cannot be removed ($err)"

err=$($PSQL -c "INSERT INTO public.ns_purchase_order_lines (id, org_id, order_id, position, product_id, name, qty, cost, base_qty) VALUES ('33333333-3333-3333-3333-333333333333','$ORG','po_lock_1',1,NULL,'صنف',1,10,1)" 2>&1 || true)
echo "$err" | grep -q 'cannot be added' && check 0 "a line cannot be added to a received order" || check 1 "a line cannot be added to a received order ($err)"

$PSQL -c "UPDATE public.ns_purchase_order_docs SET status = 'cancelled' WHERE id='po_lock_1'" >/dev/null 2>&1 || true
st=$($PSQL -c "select status from public.ns_purchase_order_docs where id='po_lock_1'")
[ "$st" = "cancelled" ] && check 0 "the status may still move: a cancellation is a new fact, not an edit" || check 1 "the status may still move ($st)"

$PSQL -c "UPDATE public.ns_purchase_order_lines SET qty = 7 WHERE order_id='po_lock_2'" >/dev/null 2>&1 || true
q=$($PSQL -c "select qty from public.ns_purchase_order_lines where order_id='po_lock_2'")
[ "$(echo "$q" | cut -d. -f1)" = "7" ] && check 0 "an order that has not been received is still editable" || check 1 "an order that has not been received is still editable ($q)"

if [ "$fails" -ne 0 ]; then echo "po-lock: FAILED — $fails of 7" >&2; exit 1; fi
echo "po-lock: OK — a received order's money and quantities are frozen, its status is not, and a draft order still edits"
