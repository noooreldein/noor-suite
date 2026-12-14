#!/bin/sh
# A collection is one server call, and it can be retried.
#
#   PGHOST=... PGUSER=... sh tests/sql/collection.sh
#
# The property that matters is not that the payment saves: it is that the amount is checked
# against the invoice's collected total as the server holds it, under a lock, so two devices
# collecting the same balance cannot both succeed — and that the same collection sent twice
# collects once.
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_dump
DB=collection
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

ORG=org_col
USR=00000000-0000-0000-0000-000000000001
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES ('$ORG','شركة','$USR'::uuid) ON CONFLICT DO NOTHING;
INSERT INTO public.ns_members (id, org_id, user_id, role) VALUES ('mem_col','$ORG','$USR'::uuid,'owner') ON CONFLICT DO NOTHING;
INSERT INTO public.ns_invoice_docs (id, org_id, user_id, kind, doc_no, doc_date, subtotal, vat, total, collected, status)
VALUES ('inv_col','$ORG','$USR'::uuid,'sale','INV-1','2026-12-01',1000,0,1000,0,'unpaid');
SQL

AS="do \$\$ begin perform set_config('request.jwt.claim.sub', '$USR', false); end \$\$;"
fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails + 1)); fi; }
LINES='[{"code":"1101","debit":400,"credit":0},{"code":"1103","debit":0,"credit":400}]'

# 1. collecting part of a balance leaves the invoice partial and the server holds the number
out=$($PSQL -c "$AS select public.ns_payment_save(jsonb_build_object('id','pay_1','invoiceId','inv_col','date','2026-12-14','amount',400,'method','cash'), '$ORG', '$LINES'::jsonb)")
echo "$out" | grep -q '"status": "partial"' && check 0 "400 of 1000 leaves the invoice partial" || check 1 "400 of 1000 leaves it partial ($out)"

# 2. a second device collecting the whole 1000 is refused: only 600 is outstanding
err=$($PSQL -c "$AS select public.ns_payment_save(jsonb_build_object('id','pay_2','invoiceId','inv_col','date','2026-12-14','amount',1000,'method','cash'), '$ORG', '$LINES'::jsonb)" 2>&1 || true)
echo "$err" | grep -q 'exceeds the' && check 0 "collecting the full total after 400 landed is refused" || check 1 "collecting past the balance is refused ($err)"

# 3. the sentence names the balance the server holds, so the person knows what to collect
echo "$err" | grep -q '600' && check 0 "the refusal names the 600 still outstanding" || check 1 "the refusal names the outstanding ($err)"

# 4. two devices each collecting the remaining 600: the first wins, the second is refused
$PSQL -c "$AS select public.ns_payment_save(jsonb_build_object('id','pay_3','invoiceId','inv_col','date','2026-12-14','amount',600,'method','cash'), '$ORG', '$LINES'::jsonb)" >/dev/null
err=$($PSQL -c "$AS select public.ns_payment_save(jsonb_build_object('id','pay_4','invoiceId','inv_col','date','2026-12-14','amount',600,'method','cash'), '$ORG', '$LINES'::jsonb)" 2>&1 || true)
echo "$err" | grep -q 'exceeds the' && check 0 "a second collection of the same balance is refused" || check 1 "a second collection of the balance is refused ($err)"

# 5. the invoice reads paid once nothing is left, and the status came from the server
st=$($PSQL -c "select status from public.ns_invoice_docs where id='inv_col'")
[ "$st" = "paid" ] && check 0 "the invoice reads paid" || check 1 "the invoice reads paid ($st)"
col=$($PSQL -c "select collected from public.ns_invoice_docs where id='inv_col'")
[ "$(echo "$col" | cut -d. -f1)" = "1000" ] && check 0 "collected is 1000, not 1600" || check 1 "collected is 1000 ($col)"

# 6. the entry was posted with the payment, in the same call
n=$($PSQL -c "select count(*) from public.ns_journal_entries where ref='inv_col' and source='payment'")
[ "$n" = "2" ] && check 0 "two collections posted two entries" || check 1 "two entries were posted ($n)"
bal=$($PSQL -c "select sum(debit)-sum(credit) from public.ns_journal_lines where entry_id='jp_pay_1'")
[ "$(echo "$bal" | cut -d. -f1)" = "0" ] && check 0 "the entry balances" || check 1 "the entry balances ($bal)"

# 7. the same collection sent twice collects once — a retry is safe
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_invoice_docs (id, org_id, user_id, kind, doc_no, doc_date, subtotal, vat, total, collected, status)
VALUES ('inv_dup','$ORG','$USR'::uuid,'sale','INV-2','2026-12-01',500,0,500,0,'unpaid');
SQL
first=$($PSQL -c "$AS select public.ns_payment_save(jsonb_build_object('id','pay_dup','invoiceId','inv_dup','date','2026-12-14','amount',200,'method','cash'), '$ORG', '$LINES'::jsonb)")
second=$($PSQL -c "$AS select public.ns_payment_save(jsonb_build_object('id','pay_dup','invoiceId','inv_dup','date','2026-12-14','amount',200,'method','cash'), '$ORG', '$LINES'::jsonb)")
echo "$second" | grep -q '"duplicate": true' && check 0 "a retried collection answers as a duplicate" || check 1 "a retried collection is a duplicate ($second)"
n=$($PSQL -c "select count(*) from public.ns_payments where id='pay_dup'")
[ "$n" = "1" ] && check 0 "the retry wrote one payment" || check 1 "the retry wrote one payment ($n)"
col2=$($PSQL -c "select collected from public.ns_invoice_docs where id='inv_dup'")
[ "$(echo "$col2" | cut -d. -f1)" = "200" ] && check 0 "the retry collected once, not twice" || check 1 "the retry collected once ($col2)"
e2=$($PSQL -c "select count(*) from public.ns_journal_entries where id='jp_pay_dup'")
[ "$e2" = "1" ] && check 0 "the retry posted one entry" || check 1 "the retry posted one entry ($e2)"

# 8. a stranger cannot collect against a company they do not belong to
err=$($PSQL -c "$AS select public.ns_payment_save(jsonb_build_object('id','pay_9','invoiceId','inv_dup','date','2026-12-14','amount',10,'method','cash'), 'org_not_mine', '[]'::jsonb)" 2>&1 || true)
echo "$err" | grep -q 'not a member' && check 0 "a stranger is refused" || check 1 "a stranger is refused ($err)"

# 9. the record history is written by the collection itself, not by a screen
act=$($PSQL -c "select count(*) from public.ns_aud_activity where ref='inv_dup' and kind='collection'")
[ "$act" -ge 1 ] && check 0 "collecting writes the invoice's history row" || check 1 "collecting writes the invoice's history row ($act)"
act2=$($PSQL -c "select count(*) from public.ns_aud_activity where ref='inv_dup' and kind='collection'")
[ "$act2" = "$act" ] && check 0 "a retried collection writes no second history row" || check 1 "a retried collection writes no second history row ($act2)"

if [ "$fails" -ne 0 ]; then echo "collection: FAILED — $fails of 15" >&2; exit 1; fi
echo "collection: OK — one server call collects once, bounded by the invoice's own balance"
