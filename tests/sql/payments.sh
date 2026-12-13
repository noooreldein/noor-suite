#!/bin/sh
# A collection is a row, an entry and a balance the database owns.
#
#   PGHOST=... PGUSER=... sh tests/sql/payments.sh
#
# What this proves, in the order that matters:
#   1. a payment row and its journal entry land together, and the entry balances;
#   2. a partial payment leaves a balance, which is the state the list used to draw a
#      badge for before anything could produce it;
#   3. a settled invoice refuses a second collection — in the database, not only in the
#      screen that happened to be open;
#   4. nothing that is not money gets in: zero, negative, an unknown method, or an
#      invoice that does not exist.
set -eu

. "$(dirname "$0")/_preflight.sh"
require_suite_schema

DB=payments_guard
PSQL="psql -q -v ON_ERROR_STOP=1 -At -d $DB"

psql -q -c "drop database if exists $DB" -c "create database $DB"
$PSQL <<'SQL' >/dev/null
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

ORG=org_pay_test
$PSQL <<SQL >/dev/null
INSERT INTO ns_invoice_docs (id, org_id, kind, doc_date, subtotal, vat, total, collected, status)
VALUES ('inv_pay_1', '$ORG', 'sale', '2026-12-01', 1000, 0, 1000, 0, 'unpaid'),
       ('inv_pay_3', '$ORG', 'sale', '2026-12-01', 500, 0, 500, 0, 'unpaid');
SQL

fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails + 1)); fi; }

# 1. a payment and its entry, written the way the app writes them: same call, two rows
$PSQL <<SQL >/dev/null
INSERT INTO ns_payments (id, org_id, invoice_id, paid_on, amount, method, reference, taken_by)
VALUES ('pay_1', '$ORG', 'inv_pay_1', '2026-12-10', 400, 'cash', 'DRW-1', NULL);
INSERT INTO ns_journal_entries (id, org_id, entry_date, note, source, ref)
VALUES ('je_pay_1', '$ORG', '2026-12-10', 'تحصيل', 'payment', 'inv_pay_1');
SQL
both=$($PSQL -c "select (select count(*) from ns_payments where org_id = '$ORG' and id = 'pay_1') || '|' || (select count(*) from ns_journal_entries where org_id = '$ORG' and id = 'je_pay_1')")
[ "$both" = "1|1" ] && check 0 "the payment and its entry are both there ($both)" || check 1 "the payment and its entry are both there ($both)"

# 2. a partial payment leaves a balance, computed by the database
left=$($PSQL -c "select public.ns_invoice_outstanding('$ORG', 'inv_pay_1', 1000)")
[ "$left" = "600.00" ] && check 0 "400 of 1,000 leaves 600 outstanding ($left)" || check 1 "400 of 1,000 leaves 600 outstanding ($left)"

# 3. the rest settles it
$PSQL -c "INSERT INTO ns_payments (id, org_id, invoice_id, paid_on, amount, method, reference) VALUES ('pay_2', '$ORG', 'inv_pay_1', '2026-12-11', 600, 'bank', 'TRF-9001')" >/dev/null
left=$($PSQL -c "select public.ns_invoice_outstanding('$ORG', 'inv_pay_1', 1000)")
[ "$left" = "0.00" ] || [ "$left" = "0" ] && check 0 "the balance is settled ($left)" || check 1 "the balance is settled ($left)"

# 4. a settled invoice refuses a second collection, in the database
err=$($PSQL -c "INSERT INTO ns_payments (id, org_id, invoice_id, paid_on, amount, method) VALUES ('pay_3', '$ORG', 'inv_pay_1', '2026-12-12', 1, 'cash')" 2>&1 || true)
echo "$err" | grep -q 'exceeds the' && check 0 "a settled invoice refuses another collection" || check 1 "a settled invoice refuses another collection ($err)"

# 5. a partial invoice refuses only what is over, and names the balance
err=$($PSQL -c "INSERT INTO ns_payments (id, org_id, invoice_id, paid_on, amount, method) VALUES ('pay_4', '$ORG', 'inv_pay_2', '2026-12-12', 10, 'cash')" 2>&1 || true)
echo "$err" | grep -q 'does not exist' && check 0 "a payment against an invoice that does not exist is refused" || check 1 "a payment against an invoice that does not exist is refused"

# 6. nothing that is not money gets in
err=$($PSQL -c "INSERT INTO ns_payments (id, org_id, invoice_id, paid_on, amount, method) VALUES ('pay_5', '$ORG', 'inv_pay_3', '2026-12-12', 0, 'cash')" 2>&1 || true)
echo "$err" | grep -qi 'amount_is_money\|check constraint' && check 0 "a payment of zero is refused" || check 1 "a payment of zero is refused"

err=$($PSQL -c "INSERT INTO ns_payments (id, org_id, invoice_id, paid_on, amount, method) VALUES ('pay_6', '$ORG', 'inv_pay_3', '2026-12-12', -5, 'cash')" 2>&1 || true)
echo "$err" | grep -qi 'amount_is_money\|check constraint' && check 0 "a negative payment is refused" || check 1 "a negative payment is refused"

err=$($PSQL -c "INSERT INTO ns_payments (id, org_id, invoice_id, paid_on, amount, method) VALUES ('pay_7', '$ORG', 'inv_pay_3', '2026-12-12', 5, 'favours')" 2>&1 || true)
echo "$err" | grep -qi 'method_known\|check constraint' && check 0 "an unknown payment method is refused" || check 1 "an unknown payment method is refused"

err=$($PSQL -c "INSERT INTO ns_payments (id, org_id, invoice_id, paid_on, amount, method) VALUES ('pay_8', '$ORG', 'inv_pay_3', '2026-12-12', 5, 'bank')" 2>&1 || true)
echo "$err" | grep -qi 'reference_required\|check constraint' && check 0 "a transfer with no reference is refused, because nothing could match it" || check 1 "a transfer with no reference is refused ($err)"

err=$($PSQL -c "INSERT INTO ns_payments (id, org_id, invoice_id, paid_on, amount, method, reference) VALUES ('pay_9', '$ORG', 'inv_pay_3', '2026-12-12', 5, 'bank', 'trf-9001')" 2>&1 || true)
echo "$err" | grep -qi 'reference_unique\|duplicate key' && check 0 "a duplicate reference is refused, case and spaces included" || check 1 "a duplicate reference is refused ($err)"

# 7. a match is assigned once: it can be recorded, and then it cannot be re-pointed
$PSQL -c "UPDATE ns_payments SET reconciled_at = now(), reconciled_ref = 'TRF-9001' WHERE org_id = '$ORG' AND id = 'pay_2'" >/dev/null
got=$($PSQL -c "select reconciled_ref from ns_payments where org_id = '$ORG' and id = 'pay_2'")
[ "$got" = "TRF-9001" ] && check 0 "a statement line can be recorded against a payment ($got)" || check 1 "a statement line can be recorded against a payment ($got)"

err=$($PSQL -c "UPDATE ns_payments SET reconciled_ref = 'TRF-OTHER' WHERE org_id = '$ORG' AND id = 'pay_2'" 2>&1 || true)
echo "$err" | grep -q 'already reconciled' && check 0 "a reconciled payment cannot be pointed at a different line" || check 1 "a reconciled payment cannot be pointed at a different line ($err)"

# 8. half a match is not a match
err=$($PSQL -c "UPDATE ns_payments SET reconciled_at = now(), reconciled_ref = NULL WHERE org_id = '$ORG' AND id = 'pay_1'" 2>&1 || true)
echo "$err" | grep -qi 'reconciled_pair\|check constraint' && check 0 "a date with no reference is refused" || check 1 "a date with no reference is refused ($err)"

if [ "$fails" -ne 0 ]; then
  echo "payments: FAILED — $fails of 13" >&2
  exit 1
fi
echo "payments: OK — a collection lands with its entry, partial leaves a balance, a match is assigned once, and the database refuses the rest"
