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
. "$(dirname "$0")/_checks.sh"

# a payroll run, paid then cancelled
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_hr_payroll_runs (id, org_id, run_month, total, status) VALUES ('pr_1', '$ORG', '2026-12', 36500, 'paid');
UPDATE public.ns_hr_payroll_runs SET status = 'cancelled' WHERE id = 'pr_1';
SQL
N=$($PSQL -c "select count(*) from public.ns_aud_activity where ref='pr_1' and kind='payroll'")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$N" = "1" ]; then check 0 "cancelling a payroll run writes one history row"; else check 1 "cancelling a payroll run writes one history row"; fi
TXT=$($PSQL -c "select text from public.ns_aud_activity where ref='pr_1' and kind='payroll'")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$TXT" = "paid → cancelled" ]; then check 0 "the row says what changed: paid → cancelled"; else check 1 "the row says what changed: paid → cancelled"; fi
TOT=$($PSQL -c "select total from public.ns_aud_activity where ref='pr_1' and kind='payroll'")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(echo "$TOT" | cut -d. -f1)" = "36500" ]; then check 0 "the amount travels with the row"; else check 1 "the amount travels with the row"; fi

# a second change is a second row, not an overwrite
$PSQL -c "UPDATE public.ns_hr_payroll_runs SET status = 'paid' WHERE id = 'pr_1'" >/dev/null
N2=$($PSQL -c "select count(*) from public.ns_aud_activity where ref='pr_1' and kind='payroll'")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$N2" = "2" ]; then check 0 "moving back writes a second row rather than overwriting the first"; else check 1 "moving back writes a second row rather than overwriting the first"; fi

# an update that changes nothing writes nothing
$PSQL -c "UPDATE public.ns_hr_payroll_runs SET status = 'paid' WHERE id = 'pr_1'" >/dev/null
N3=$($PSQL -c "select count(*) from public.ns_aud_activity where ref='pr_1' and kind='payroll'")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$N3" = "2" ]; then check 0 "an update that changes nothing writes nothing"; else check 1 "an update that changes nothing writes nothing"; fi

# a quotation decision is its own kind, so the two never mix
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_quotations (org_id, status) VALUES ('$ORG', 'sent');
UPDATE public.ns_quotations SET status = 'accepted' WHERE org_id = '$ORG';
SQL
Q=$($PSQL -c "select count(*) from public.ns_aud_activity where kind='quotation'")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$Q" = "1" ]; then check 0 "a quotation decision writes its own row"; else check 1 "a quotation decision writes its own row"; fi

# the read the tab uses: one record's rows, newest first
ID=$($PSQL -c "select id from public.ns_quotations where org_id='$ORG' limit 1")
ORDERED=$($PSQL -c "select count(*) from (select at from public.ns_aud_activity where ref='$ID' order by at desc) x")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$ORDERED" = "1" ]; then check 0 "the record's own query finds its rows"; else check 1 "the record's own query finds its rows"; fi

# a purchase order: the approval is the row a buyer is asked about
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_purchase_order_docs (id, org_id, order_no, status, total) VALUES ('po_1', '$ORG', 'PO-1', 'draft', 4000);
UPDATE public.ns_purchase_order_docs SET status = 'approved' WHERE id = 'po_1';
SQL
PO=$($PSQL -c "select text from public.ns_aud_activity where ref='po_1' and kind='purchase_order'")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$PO" = "draft → approved" ]; then check 0 "a purchase order's approval writes its own row"; else check 1 "a purchase order's approval writes its own row"; fi

# a project: the status a customer asks about when a brief seems stuck
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_projects (org_id, name, status) VALUES ('$ORG', 'مشروع', 'draft');
UPDATE public.ns_projects SET status = 'analyzing' WHERE org_id = '$ORG';
SQL
# the amount must travel on every table that has one: to_jsonb(NEW)->>'total' turns a
# renamed column into a silent zero, so the gate asks per table rather than once
POT=$($PSQL -c "select total from public.ns_aud_activity where ref='po_1' and kind='purchase_order'")
if [ "$(echo "$POT" | cut -d. -f1)" = "4000" ]; then check 0 "the purchase order's amount travels with its row"; else check 1 "the purchase order's amount travels with its row ($POT)"; fi
PRT=$($PSQL -c "select total from public.ns_aud_activity where ref='pr_1' and kind='payroll' limit 1")
if [ "$(echo "$PRT" | cut -d. -f1)" = "36500" ]; then check 0 "the payroll amount travels with its row"; else check 1 "the payroll amount travels with its row ($PRT)"; fi

PJ=$($PSQL -c "select count(*) from public.ns_aud_activity where kind='project' and text='draft → analyzing'")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$PJ" = "1" ]; then check 0 "a project moving into analysis writes its own row"; else check 1 "a project moving into analysis writes its own row"; fi

finish "record-history" "every transition is a row, with the amount where the table has one"
