#!/bin/sh
# 076 corrects the historical journals that posted a document's gross — and refuses when
# it cannot know the split.
#
#   PGHOST=... PGUSER=... sh tests/sql/vat-backfill.sh
#
# What this proves:
#   1. a sale, a purchase and a return posted gross each get one correcting entry, on the
#      right accounts and the right way round, dated with the entry they correct;
#   2. the original entry is not edited: its lines are byte-identical afterwards;
#   3. a document that says it carried no VAT is left alone, and one already split is too;
#   4. a second run adds nothing (the correcting id is derived, not generated);
#   5. a document whose split cannot be read stops the whole migration, and it changes
#      nothing at all — not even the documents it could have fixed;
#   6. a closed period is a refusal, not a place to post anyway.
set -eu

. "$(dirname "$0")/_preflight.sh"
require_suite_dump
. "$(dirname "$0")/_checks.sh"

MIG=docs/merge/port/076_vat_backfill.sql

# A database with the suite's schema in it. The fixtures are history: documents whose
# subtotal and vat were never filled in cannot be written under the 059 constraint, so the
# constraint is lifted for the insert and put back NOT VALID afterwards — exactly the state
# a database that predates 059 is in.
build() {
  db=$1
  psql -q -c "drop database if exists $db" -c "create database $db"
  psql -q -v ON_ERROR_STOP=1 -At -d "$db" >/dev/null <<'SQL'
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
  psql -q -v ON_ERROR_STOP=1 -d "$db" -f deploy/db/10-supabase-compat.sql >/dev/null
  psql -q -v ON_ERROR_STOP=1 -d "$db" -f docs/supabase-schema.sql >/dev/null
}

DB=vat_backfill
DB_REFUSE=vat_backfill_refuse
cleanup() {
  psql -q -d postgres -c "drop database if exists $DB" >/dev/null 2>&1 || true
  psql -q -d postgres -c "drop database if exists $DB_REFUSE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

ORG=org_vb

# ---- the fixtures ----------------------------------------------------------
build "$DB"
psql -q -v ON_ERROR_STOP=1 -At -d "$DB" >/dev/null <<SQL
ALTER TABLE public.ns_invoice_docs DROP CONSTRAINT IF EXISTS ns_invoice_docs_vat_adds_up;
INSERT INTO public.ns_invoice_docs (id, org_id, kind, doc_date, doc_no, subtotal, vat, total, collected, status) VALUES
 ('d_sale',  '$ORG','sale',    '2026-11-05','INV-1',1000,140,1140,0,'unpaid'),
 ('d_pur',   '$ORG','purchase','2026-11-06','PO-1',  500, 70, 570,0,'unpaid'),
 ('d_ret',   '$ORG','return',  '2026-11-07','RET-1', 200, 28, 228,0,'unpaid'),
 ('d_etax',  '$ORG','sale',    '2026-11-08','INV-2',   0,  0,1140,0,'unpaid'),
 ('d_zero',  '$ORG','sale',    '2026-11-09','INV-3', 300,  0, 300,0,'unpaid'),
 ('d_split', '$ORG','sale',    '2026-11-10','INV-4',1000,140,1140,0,'unpaid');
UPDATE public.ns_invoice_docs SET etax = '{"taxableItems":[{"rate":14,"amount":140}]}'::jsonb WHERE id = 'd_etax';
ALTER TABLE public.ns_invoice_docs ADD CONSTRAINT ns_invoice_docs_vat_adds_up
  CHECK (round(subtotal + vat, 2) = round(total, 2)) NOT VALID;

INSERT INTO public.ns_journal_entries (id, org_id, entry_date, note, source, ref) VALUES
 ('j_sale', '$ORG','2026-11-05','فاتورة مبيعات','sale','d_sale'),
 ('j_pur',  '$ORG','2026-11-06','فاتورة مشتريات','purchase','d_pur'),
 ('j_ret',  '$ORG','2026-11-07','مرتجع','return','d_ret'),
 ('j_etax', '$ORG','2026-11-08','فاتورة مبيعات','sale','d_etax'),
 ('j_zero', '$ORG','2026-11-09','فاتورة مبيعات','sale','d_zero'),
 ('j_split','$ORG','2026-11-10','فاتورة مبيعات','sale','d_split');
INSERT INTO public.ns_journal_lines (org_id, entry_id, position, code, debit, credit) VALUES
 ('$ORG','j_sale',0,'4101',0,1140), ('$ORG','j_sale',1,'1101',1140,0),
 ('$ORG','j_pur',0,'1103',570,0),   ('$ORG','j_pur',1,'2101',0,570),
 ('$ORG','j_ret',0,'4101',228,0),   ('$ORG','j_ret',1,'1101',0,228),
 ('$ORG','j_etax',0,'4101',0,1140), ('$ORG','j_etax',1,'1101',1140,0),
 ('$ORG','j_zero',0,'4101',0,300),  ('$ORG','j_zero',1,'1101',300,0),
 ('$ORG','j_split',0,'4101',0,1000),('$ORG','j_split',1,'2102',0,140),('$ORG','j_split',2,'1101',1140,0);
SQL

before=$(psql -At -d "$DB" -c "select md5(string_agg(entry_id||code||debit||credit, '|' order by entry_id, position))
                                 from public.ns_journal_lines where entry_id like 'j\_%'")

psql -q -v ON_ERROR_STOP=1 -d "$DB" -f "$MIG" >/dev/null
check $? "076 applies to a database of gross journals"

# ---- 1. one correcting entry per document, on the right accounts ----------
n=$(psql -At -d "$DB" -c "select count(*) from public.ns_journal_entries where source = 'vat_backfill'")
[ "$n" = "4" ] && check 0 "four documents corrected — sale, purchase, return, and the one whose rate is on the document" \
                || check 1 "four documents corrected (found $n)"

line() { psql -At -d "$DB" -c "select code||' '||debit||' '||credit from public.ns_journal_lines
                                where entry_id = 'vatfix_$1' and code = '$2'"; }
[ "$(line j_sale 4101)" = "4101 140.00 0.00" ] && check 0 "the sale takes 140 back out of revenue" \
                                              || check 1 "the sale takes 140 back out of revenue ($(line j_sale 4101))"
[ "$(line j_sale 2102)" = "2102 0.00 140.00" ] && check 0 "and puts it on the output-VAT account as owed" \
                                              || check 1 "and puts it on the output-VAT account as owed ($(line j_sale 2102))"
[ "$(line j_pur 1106)" = "1106 70.00 0.00" ] && check 0 "the purchase claims 70 of input VAT" \
                                            || check 1 "the purchase claims 70 of input VAT ($(line j_pur 1106))"
[ "$(line j_pur 1103)" = "1103 0.00 70.00" ] && check 0 "and takes it out of inventory" \
                                            || check 1 "and takes it out of inventory ($(line j_pur 1103))"
[ "$(line j_ret 2102)" = "2102 28.00 0.00" ] && check 0 "the return reverses the output VAT instead of increasing it" \
                                            || check 1 "the return reverses the output VAT ($(line j_ret 2102))"
[ "$(line j_etax 2102)" = "2102 0.00 140.00" ] && check 0 "a document with no columns but its own recorded rate is split by that rate" \
                                              || check 1 "a document with only its recorded rate is split by that rate ($(line j_etax 2102))"

# every correcting entry is dated with the entry it corrects
bad=$(psql -At -d "$DB" -c "select count(*) from public.ns_journal_entries v
                              join public.ns_journal_entries o on v.id = 'vatfix_'||o.id
                             where v.entry_date is distinct from o.entry_date")
[ "$bad" = "0" ] && check 0 "every correction is dated with the entry it corrects, so it lands in the period that was wrong" \
                 || check 1 "every correction is dated with its entry ($bad differ)"

# ---- 2. the original entry is untouched -----------------------------------
after=$(psql -At -d "$DB" -c "select md5(string_agg(entry_id||code||debit||credit, '|' order by entry_id, position))
                                from public.ns_journal_lines where entry_id like 'j\_%'")
[ "$before" = "$after" ] && check 0 "no original entry was edited — the correcting entries are new rows" \
                        || check 1 "no original entry was edited (the lines changed)"

# ---- 3. nothing to correct means nothing written --------------------------
z=$(psql -At -d "$DB" -c "select count(*) from public.ns_journal_entries where id in ('vatfix_j_zero','vatfix_j_split')")
[ "$z" = "0" ] && check 0 "a document that carried no VAT, and one already split, are left alone" \
               || check 1 "a zero-VAT document and an already-split one are left alone ($z written)"

# the whole ledger still balances
bal=$(psql -At -d "$DB" -c "select sum(debit) - sum(credit) from public.ns_journal_lines")
[ "$bal" = "0.00" ] && check 0 "the ledger still balances after the corrections" \
                   || check 1 "the ledger still balances ($bal)"

# ---- 4. idempotent --------------------------------------------------------
e1=$(psql -At -d "$DB" -c "select count(*) from public.ns_journal_entries")
l1=$(psql -At -d "$DB" -c "select count(*) from public.ns_journal_lines")
psql -q -v ON_ERROR_STOP=1 -d "$DB" -f "$MIG" >/dev/null
e2=$(psql -At -d "$DB" -c "select count(*) from public.ns_journal_entries")
l2=$(psql -At -d "$DB" -c "select count(*) from public.ns_journal_lines")
[ "$e1" = "$e2" ] && [ "$l1" = "$l2" ] && check 0 "a second run adds nothing ($e1 entries, $l1 lines, unchanged)" \
                                        || check 1 "a second run adds nothing ($e1/$l1 became $e2/$l2)"

# ---- 5. an unknown split refuses the whole migration ----------------------
build "$DB_REFUSE"
psql -q -v ON_ERROR_STOP=1 -At -d "$DB_REFUSE" >/dev/null <<SQL
ALTER TABLE public.ns_invoice_docs DROP CONSTRAINT IF EXISTS ns_invoice_docs_vat_adds_up;
INSERT INTO public.ns_invoice_docs (id, org_id, kind, doc_date, doc_no, subtotal, vat, total, collected, status) VALUES
 ('d_ok',  '$ORG','sale','2026-11-05','INV-1',1000,140,1140,0,'unpaid'),
 ('d_unk', '$ORG','sale','2026-11-06','INV-2',   0,  0,1140,0,'unpaid');
ALTER TABLE public.ns_invoice_docs ADD CONSTRAINT ns_invoice_docs_vat_adds_up
  CHECK (round(subtotal + vat, 2) = round(total, 2)) NOT VALID;
INSERT INTO public.ns_journal_entries (id, org_id, entry_date, note, source, ref) VALUES
 ('j_ok', '$ORG','2026-11-05','فاتورة مبيعات','sale','d_ok'),
 ('j_unk','$ORG','2026-11-06','فاتورة مبيعات','sale','d_unk');
INSERT INTO public.ns_journal_lines (org_id, entry_id, position, code, debit, credit) VALUES
 ('$ORG','j_ok',0,'4101',0,1140),  ('$ORG','j_ok',1,'1101',1140,0),
 ('$ORG','j_unk',0,'4101',0,1140), ('$ORG','j_unk',1,'1101',1140,0);
SQL

err=$(psql -q -v ON_ERROR_STOP=1 -d "$DB_REFUSE" -f "$MIG" 2>&1 || true)
echo "$err" | grep -q '076:' && check 0 "a document whose split cannot be read stops the migration" \
                            || check 1 "a document whose split cannot be read stops the migration ($err)"
echo "$err" | grep -q 'd_unk' && check 0 "and the refusal names the document, so it can be fixed" \
                             || check 1 "the refusal names the document ($err)"
left=$(psql -At -d "$DB_REFUSE" -c "select count(*) from public.ns_journal_entries where source = 'vat_backfill'")
[ "$left" = "0" ] && check 0 "and it changes nothing — not even the document it could have corrected" \
                 || check 1 "and it changes nothing ($left correcting entries were written anyway)"

# ---- 6. a closed period is a refusal, not a place to post ------------------
psql -q -v ON_ERROR_STOP=1 -At -d "$DB_REFUSE" >/dev/null <<SQL
UPDATE public.ns_invoice_docs SET subtotal = 1000, vat = 140, total = 1140 WHERE id = 'd_unk';
INSERT INTO public.ns_closed_periods (org_id, period, closed_by_name) VALUES ('$ORG','2026-11','t');
SQL
err=$(psql -q -v ON_ERROR_STOP=1 -d "$DB_REFUSE" -f "$MIG" 2>&1 || true)
echo "$err" | grep -q 'period (2026-11) is closed' && check 0 "a correction into a closed period is refused, and says which period" \
                                                  || check 1 "a correction into a closed period is refused ($err)"

finish "vat-backfill" "076 corrects gross history, refuses when it cannot know, and is idempotent"
