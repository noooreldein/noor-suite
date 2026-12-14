#!/bin/sh
# The branch guards must name the table the app writes.
#
# ns_op_branches is the app's branch table and its ids are bare (main,
# brn_5dd84eb478a9). ns_branches is the old JSONB table with org-prefixed ids
# (org_x_main) that a trigger mirrors into ns_op_branches. Pointing a guard at
# ns_branches refuses the ordinary case: every stock move and every sale with a
# branch. That is exactly what 042 did, undoing 039, and it took a fork to notice.
#
# This fails if a guard is pointed back at ns_branches, and it proves both
# directions: a branch that exists is accepted, a branch that does not is refused.
set -eu

. "$(dirname "$0")/_preflight.sh"
: "${PGHOST:=127.0.0.1}"; export PGHOST
: "${PGUSER:=postgres}"; export PGUSER
: "${PGPASSWORD:=postgres}"; export PGPASSWORD
: "${PGDATABASE:=postgres}"; export PGDATABASE
export PGOPTIONS='-c jit=off'

ORG=org_branchguard
BR=brn_branchguard
PRO=pro_branchguard
PAR=par_branchguard
USR=22222222-3333-4444-5555-666666666666

q() { psql -qtA -v ON_ERROR_STOP=1 -c "$1"; }
fail=0

# ---------- 1. the structure: which table do the branch guards name? ----------
defs=$(q "SELECT c.relname || '|' || pg_get_triggerdef(t.oid)
            FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
           WHERE NOT t.tgisinternal
             AND t.tgfoid = 'public.ns_jsonb_ref_guard'::regproc
             AND c.relname IN ('ns_stock_moves','ns_invoices','ns_purchase_orders','ns_shifts');")
for t in ns_stock_moves ns_invoices ns_purchase_orders ns_shifts; do
  line=$(echo "$defs" | grep "^$t|" || true)
  if [ -z "$line" ]; then
    echo "branch-reference-guards: FAILED — $t has no reference guard at all"; fail=1; continue
  fi
  echo "$line" | grep -q 'branchId:ns_op_branches' || { echo "branch-reference-guards: FAILED — $t does not check branchId against ns_op_branches"; fail=1; }
  echo "$line" | grep -q 'branchId:ns_branches' && { echo "branch-reference-guards: FAILED — $t checks branchId against ns_branches, which the app does not write"; fail=1; }
done

# ---------- 2. the behaviour, on a company of its own ----------
out=$(psql -qtA -v ON_ERROR_STOP=0 <<SQL 2>&1
BEGIN;
SET CONSTRAINTS ALL IMMEDIATE;
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES ('$ORG', 'شركة اختبار', '$USR');
INSERT INTO public.ns_op_branches (id, org_id, user_id, name) VALUES ('$BR', '$ORG', '$USR', 'فرع');
INSERT INTO public.ns_catalog_products (id, org_id, sku, name, cost, price, min_stock, is_service)
VALUES ('$PRO', '$ORG', 'BG-1', 'صنف', 0, 0, 0, false);
INSERT INTO public.ns_business_partners (id, org_id, user_id, name, type) VALUES ('$PAR', '$ORG', '$USR', 'جهة', 'customer');

-- a branch that exists is accepted, on the stock move and on the invoice
INSERT INTO public.ns_stock_moves (id, user_id, org_id, data)
VALUES ('sm_bg_ok', '$USR', '$ORG', jsonb_build_object('id','sm_bg_ok','branchId','$BR','productId','$PRO','delta',1,'type','adjust'));
INSERT INTO public.ns_invoices (id, user_id, org_id, data)
VALUES ('inv_bg_ok', '$USR', '$ORG', jsonb_build_object('id','inv_bg_ok','kind','sale','partnerId','$PAR','branchId','$BR','total',10,'status','paid'));
SELECT 'accepted_ok=' || ((SELECT count(*) FROM public.ns_stock_moves WHERE id='sm_bg_ok') = 1
                      AND (SELECT count(*) FROM public.ns_invoices WHERE id='inv_bg_ok') = 1);

-- a branch that does not exist is still refused, loudly, on both
DO \$\$
BEGIN
  INSERT INTO public.ns_stock_moves (id, user_id, org_id, data)
  VALUES ('sm_bg_bad', '$USR', '$ORG', jsonb_build_object('id','sm_bg_bad','branchId','no_such_branch','productId','$PRO','delta',1,'type','adjust'));
  RAISE EXCEPTION 'stock move with a missing branch was accepted';
EXCEPTION WHEN foreign_key_violation THEN
  RAISE NOTICE 'stock move refused';
END \$\$;
DO \$\$
BEGIN
  INSERT INTO public.ns_invoices (id, user_id, org_id, data)
  VALUES ('inv_bg_bad', '$USR', '$ORG', jsonb_build_object('id','inv_bg_bad','kind','sale','partnerId','$PAR','branchId','no_such_branch','total',10,'status','paid'));
  RAISE EXCEPTION 'invoice with a missing branch was accepted';
EXCEPTION WHEN foreign_key_violation THEN
  RAISE NOTICE 'invoice refused';
END \$\$;
ROLLBACK;
SQL
)

check() { echo "$out" | grep -q "$1" || { echo "branch-reference-guards: FAILED — $2"; fail=1; }; }
check '^accepted_ok=true$'  'a branch that exists was not accepted'
check 'stock move refused'  'a stock move naming a missing branch was accepted'
check 'invoice refused'     'an invoice naming a missing branch was accepted'

left=$(q "SELECT (SELECT count(*) FROM public.ns_stock_moves WHERE org_id='$ORG') + (SELECT count(*) FROM public.ns_invoices WHERE org_id='$ORG') + (SELECT count(*) FROM public.ns_op_branches WHERE org_id='$ORG') + (SELECT count(*) FROM public.ns_orgs WHERE id='$ORG');")
[ "$left" = "0" ] || { echo "branch-reference-guards: FAILED — $left probe rows survived the rollback"; fail=1; }

[ "$fail" = "0" ] && echo "branch-reference-guards: OK — the branch guards name ns_op_branches and still refuse a branch that does not exist"
exit "$fail"
