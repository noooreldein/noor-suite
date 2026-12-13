#!/bin/sh
# A record's history is written where the record changes, and every transition is kept.
#
#   PGHOST=... PGUSER=... sh tests/sql/record-history.sh
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_schema
DB=record_history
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

ORG=org_rh
fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails + 1)); fi; }

# a payroll run, paid then cancelled
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_hr_payroll_runs (id, org_id, run_month, total, status) VALUES ('pr_1', '$ORG', '2026-12', 36500, 'paid');
UPDATE public.ns_hr_payroll_runs SET status = 'cancelled' WHERE id = 'pr_1';
SQL
N=$($PSQL -c "select count(*) from public.ns_aud_activity where ref='pr_1' and kind='payroll'")
[ "$N" = "1" ]; check $? "cancelling a payroll run writes one history row"
TXT=$($PSQL -c "select text from public.ns_aud_activity where ref='pr_1' and kind='payroll'")
[ "$TXT" = "paid → cancelled" ]; check $? "the row says what changed: paid → cancelled"
TOT=$($PSQL -c "select total from public.ns_aud_activity where ref='pr_1' and kind='payroll'")
[ "$(echo "$TOT" | cut -d. -f1)" = "36500" ]; check $? "the amount travels with the row"

# a second change is a second row, not an overwrite
$PSQL -c "UPDATE public.ns_hr_payroll_runs SET status = 'paid' WHERE id = 'pr_1'" >/dev/null
N2=$($PSQL -c "select count(*) from public.ns_aud_activity where ref='pr_1' and kind='payroll'")
[ "$N2" = "2" ]; check $? "moving back writes a second row rather than overwriting the first"

# an update that changes nothing writes nothing
$PSQL -c "UPDATE public.ns_hr_payroll_runs SET status = 'paid' WHERE id = 'pr_1'" >/dev/null
N3=$($PSQL -c "select count(*) from public.ns_aud_activity where ref='pr_1' and kind='payroll'")
[ "$N3" = "2" ]; check $? "an update that changes nothing writes nothing"

# a quotation decision is its own kind, so the two never mix
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_quotations (org_id, status) VALUES ('$ORG', 'sent');
UPDATE public.ns_quotations SET status = 'accepted' WHERE org_id = '$ORG';
SQL
Q=$($PSQL -c "select count(*) from public.ns_aud_activity where kind='quotation'")
[ "$Q" = "1" ]; check $? "a quotation decision writes its own row"

# the read the tab uses: one record's rows, newest first
ID=$($PSQL -c "select id from public.ns_quotations where org_id='$ORG' limit 1")
ORDERED=$($PSQL -c "select count(*) from (select at from public.ns_aud_activity where ref='$ID' order by at desc) x")
[ "$ORDERED" = "1" ]; check $? "the record's own query finds its rows"

# a purchase order: the approval is the row a buyer is asked about
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_purchase_order_docs (id, org_id, order_no, status, total) VALUES ('po_1', '$ORG', 'PO-1', 'draft', 4000);
UPDATE public.ns_purchase_order_docs SET status = 'approved' WHERE id = 'po_1';
SQL
PO=$($PSQL -c "select text from public.ns_aud_activity where ref='po_1' and kind='purchase_order'")
[ "$PO" = "draft → approved" ]; check $? "a purchase order's approval writes its own row"

# a project: the status a customer asks about when a brief seems stuck
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_projects (org_id, name, status) VALUES ('$ORG', 'مشروع', 'draft');
UPDATE public.ns_projects SET status = 'analyzing' WHERE org_id = '$ORG';
SQL
PJ=$($PSQL -c "select count(*) from public.ns_aud_activity where kind='project' and text='draft → analyzing'")
[ "$PJ" = "1" ]; check $? "a project moving into analysis writes its own row"

echo
if [ "$fails" -ne 0 ]; then echo "$fails check(s) failed"; exit 1; fi
echo "record-history: all checks passed"
