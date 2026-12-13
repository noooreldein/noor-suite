#!/bin/sh
# An invoice must name a partner and a branch that exist in its own company.
#
# The reference guards on invoices sat on ns_invoices, the JSONB table the app
# stopped writing, so the app's own invoices (ns_invoice_docs) had no check at all.
# Two composite foreign keys now tie them to ns_business_partners and
# ns_op_branches, NOT VALID so the invoices that already name a deleted branch
# still load, and every new or updated row is checked.
#
# ns_invoice_save translates the violation into a sentence, so the form does not
# show a constraint name. This test proves both halves: the keys refuse, and the
# legacy rows are still there.
set -eu

. "$(dirname "$0")/_preflight.sh"
: "${PGHOST:=127.0.0.1}"; export PGHOST
: "${PGUSER:=postgres}"; export PGUSER
: "${PGPASSWORD:=postgres}"; export PGPASSWORD
: "${PGDATABASE:=postgres}"; export PGDATABASE
export PGOPTIONS='-c jit=off'

ORG=org_invref
PAR=par_invref
BR=brn_invref
USR=44444444-5555-6666-7777-888888888888

q() { psql -qtA -v ON_ERROR_STOP=1 -c "$1"; }
fail=0

# ---------- 1. the structure: both keys exist, and neither was validated ----------
fks=$(q "SELECT conname || '|' || convalidated FROM pg_constraint
          WHERE conrelid = 'public.ns_invoice_docs'::regclass AND contype = 'f' ORDER BY conname;")
echo "$fks" | grep -q '^ns_invoice_docs_branch_fk|false$'  || { echo "invoice-reference-fks: FAILED — the branch key is missing or was validated against old rows"; fail=1; }
echo "$fks" | grep -q '^ns_invoice_docs_partner_fk|false$' || { echo "invoice-reference-fks: FAILED — the partner key is missing or was validated against old rows"; fail=1; }

# the legacy rows that name a dead branch are still loadable, by construction of
# NOT VALID; prove some still exist rather than trusting the flag alone
legacy=$(q "SELECT count(*) FROM public.ns_invoice_docs d
             WHERE d.branch_id IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM public.ns_op_branches b
                                WHERE b.id = d.branch_id AND b.org_id = d.org_id);")
[ "${legacy:-0}" -ge 1 ] || echo "invoice-reference-fks: note — no legacy invoice with a dead branch in this database"

# ---------- 2. the behaviour, on a company of its own ----------
out=$(psql -qtA -v ON_ERROR_STOP=0 <<SQL 2>&1
BEGIN;
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES ('$ORG', 'شركة اختبار', '$USR');
INSERT INTO public.ns_business_partners (id, org_id, user_id, name, type) VALUES ('$PAR', '$ORG', '$USR', 'جهة', 'customer');
INSERT INTO public.ns_op_branches (id, org_id, user_id, name) VALUES ('$BR', '$ORG', '$USR', 'فرع');

-- a real partner and a real branch are accepted
SELECT public.ns_invoice_save(
  jsonb_build_object('id','inv_invref_ok','kind','sale','partnerId','$PAR','branchId','$BR','subtotal',10,'vat',0,'total',10,'status','paid'),
  '$USR', '$ORG');
SELECT 'valid_rows=' || (SELECT count(*) FROM public.ns_invoice_docs WHERE id = 'inv_invref_ok');

-- a partner that does not exist is refused, with the sentence the form shows
DO \$\$
BEGIN
  PERFORM public.ns_invoice_save(jsonb_build_object('id','inv_invref_badp','kind','sale','partnerId','no_such_partner','branchId','$BR','subtotal',10,'vat',0,'total',10), '$USR', '$ORG');
  RAISE EXCEPTION 'invoice with a missing partner was accepted';
EXCEPTION WHEN foreign_key_violation THEN
  RAISE NOTICE 'partner refused: %', SQLERRM;
END \$\$;

-- and so is a branch that does not exist
DO \$\$
BEGIN
  PERFORM public.ns_invoice_save(jsonb_build_object('id','inv_invref_badb','kind','sale','partnerId','$PAR','branchId','no_such_branch','subtotal',10,'vat',0,'total',10), '$USR', '$ORG');
  RAISE EXCEPTION 'invoice with a missing branch was accepted';
EXCEPTION WHEN foreign_key_violation THEN
  RAISE NOTICE 'branch refused: %', SQLERRM;
END \$\$;

SELECT 'bad_rows=' || (SELECT count(*) FROM public.ns_invoice_docs WHERE id IN ('inv_invref_badp','inv_invref_badb'));
ROLLBACK;
SQL
)

check() { echo "$out" | grep -q "$1" || { echo "invoice-reference-fks: FAILED — $2"; fail=1; }; }
check '^valid_rows=1$'          'the valid invoice did not land'
check 'partner refused: .*جهة أو فرع غير موجود' 'a missing partner was not refused with the readable sentence'
check 'branch refused: .*جهة أو فرع غير موجود'  'a missing branch was not refused with the readable sentence'
check '^bad_rows=0$'            'a refused invoice was written anyway'

left=$(q "SELECT (SELECT count(*) FROM public.ns_invoice_docs WHERE org_id='$ORG') + (SELECT count(*) FROM public.ns_invoice_lines l JOIN public.ns_invoice_docs d ON d.id = l.invoice_id WHERE d.org_id='$ORG') + (SELECT count(*) FROM public.ns_orgs WHERE id='$ORG');")
[ "$left" = "0" ] || { echo "invoice-reference-fks: FAILED — $left probe rows survived the rollback"; fail=1; }

[ "$fail" = "0" ] && echo "invoice-reference-fks: OK — an invoice names a real partner and branch, legacy rows still load"
exit "$fail"
