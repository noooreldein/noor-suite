#!/bin/sh
# The dashboard's profit is the books' profit.
#
#   PGHOST=... PGUSER=... sh tests/sql/dashboard-profit.sh
#
# The defect this gate exists for: the card said «صافي الربح» and printed sales
# invoices minus purchase invoices, while the accounting page printed revenue minus
# expenses from the ledger. On the seeded company that was 59,810 against −32,070 —
# same word, same company, and the one on the dashboard was the optimistic one.
# So: seed a company whose ledger has a salary expense the invoices know nothing
# about, and require that the dashboard figure equals the ledger figure and does
# NOT equal sales minus purchases.
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_schema
DB=dashboard_profit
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
$PSQL -f docs/merge/port/065_dashboard_net_profit.sql >/dev/null
$PSQL -f docs/merge/port/066_net_profit_monthly.sql >/dev/null
cleanup() { psql -q -d postgres -c "drop database if exists $DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT

ORG=org_dp
USR=00000000-0000-0000-0000-000000000001
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES ('$ORG','شركة','$USR'::uuid);
INSERT INTO public.ns_members (id, org_id, user_id, role) VALUES ('mem_dp','$ORG','$USR'::uuid,'owner');
-- invoices: 1000 sold, 400 bought. Sales minus purchases would read 600.
INSERT INTO public.ns_invoice_docs (id, org_id, user_id, kind, doc_no, doc_date, subtotal, vat, total, collected, status)
VALUES ('inv_dp_s','$ORG','$USR'::uuid,'sale','INV-1','2026-12-01',1000,0,1000,0,'unpaid'),
       ('inv_dp_p','$ORG','$USR'::uuid,'purchase','PO-1','2026-12-02',400,0,400,0,'paid');
-- the chart of accounts
INSERT INTO public.ns_led_accounts (id, org_id, user_id, code, name, acct_type, is_group, opening) VALUES
  ('acc_ar','$ORG','$USR'::uuid,'1101','العملاء','asset',false,0),
  ('acc_rev','$ORG','$USR'::uuid,'4100','المبيعات','revenue',false,0),
  ('acc_pur','$ORG','$USR'::uuid,'5100','المشتريات','expense',false,0),
  ('acc_sal','$ORG','$USR'::uuid,'5200','الرواتب','expense',false,0),
  ('acc_cash','$ORG','$USR'::uuid,'1102','النقدية','asset',false,0);
-- one sale, one purchase, one salary run: revenue 1000, expenses 400+1200 = 1600
INSERT INTO public.ns_journal_entries (id, org_id, user_id, entry_date, note) VALUES
  ('je_sale','$ORG','$USR'::uuid,'2026-12-01','بيع'),
  ('je_buy','$ORG','$USR'::uuid,'2026-12-02','شراء'),
  ('je_sal','$ORG','$USR'::uuid,'2026-12-05','رواتب');
INSERT INTO public.ns_journal_lines (org_id, entry_id, position, code, debit, credit) VALUES
  ('$ORG','je_sale',0,'1101',1000,0), ('$ORG','je_sale',1,'4100',0,1000),
  ('$ORG','je_buy',0,'5100',400,0),  ('$ORG','je_buy',1,'1102',0,400),
  ('$ORG','je_sal',0,'5200',1200,0), ('$ORG','je_sal',1,'1102',0,1200);
SQL

AS="select set_config('request.jwt.claim.sub', '$USR', false);"
fails=0
check() { if [ "$1" -eq 0 ]; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails + 1)); fi; }

FIG=$($PSQL -c "$AS select public.ns_dashboard_figures(6)::text")
num() { printf '%s' "$FIG" | python3 -c "import json,sys;d=json.load(sys.stdin);print(('%.2f'%float(d.get('$1') or 0)))"; }

# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(num net_profit)" = "-600.00" ]; then check 0 "net profit is the ledger's: 1000 − (400 + 1200) = −600, salaries included"; else check 1 "net profit is the ledger's: 1000 − (400 + 1200) = −600, salaries included"; fi
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(num ledger_expenses)" = "1600.00" ]; then check 0 "the card can be rebuilt: ledger expenses are exposed beside the profit"; else check 1 "the card can be rebuilt: ledger expenses are exposed beside the profit"; fi
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(num revenue)" = "1000.00" ]; then check 0 "the invoice revenue is still there and unchanged"; else check 1 "the invoice revenue is still there and unchanged"; fi
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(num spend)" = "400.00" ]; then check 0 "the invoice spend is still there and unchanged"; else check 1 "the invoice spend is still there and unchanged"; fi
# the regression itself: if profit is ever sales minus purchases again, this fails
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$(num net_profit)" != "600.00" ]; then check 0 "profit is not sales minus purchases (that read 600 and hid the salaries)"; else check 1 "profit is not sales minus purchases (that read 600 and hid the salaries)"; fi

# and the two paths must agree: sum the trial balance the way the accounting page does
TB=$($PSQL -c "$AS select public.ns_trial_balance(null,null)::text")
AGREE=$(printf '%s' "$TB" | python3 -c "
import json,sys
tb=json.load(sys.stdin); rows={r['code']:(float(r['debit']),float(r['credit'])) for r in tb['rows']}
rev=(0+rows.get('4100',(0,0))[1]-rows.get('4100',(0,0))[0])
exp=(rows.get('5100',(0,0))[0]-rows.get('5100',(0,0))[1])+(rows.get('5200',(0,0))[0]-rows.get('5200',(0,0))[1])
print('%.2f'%(rev-exp))")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$AGREE" = "$(num net_profit)" ]; then check 0 "the dashboard figure equals the income statement built from the trial balance"; else check 1 "the dashboard figure equals the income statement built from the trial balance"; fi

# the reports page shows the same figure per month, so it must agree with the card
MONTHLY=$($PSQL -c "$AS select public.ns_net_profit_monthly(6)::text")
MNET=$(printf '%s' "$MONTHLY" | python3 -c "import json,sys;rows=json.load(sys.stdin);print('%.2f'%float(rows[-1]['net']) if rows else 'none')")
# a failing check records a failure and moves on: a gate that exits before
# printing its summary reports success with fewer lines
if [ "$MNET" = "-600.00" ]; then check 0 "the monthly series carries the same net for the same month"; else check 1 "the monthly series carries the same net for the same month"; fi

echo
if [ "$fails" -ne 0 ]; then echo "$fails check(s) failed"; exit 1; fi
echo "dashboard-profit: all checks passed"
