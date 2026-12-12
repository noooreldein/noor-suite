#!/bin/sh
# Pins the contract of ns_product_stock_apply: it sets a quantity, it does not
# apply a movement, and it will not set one below zero.
#
# This exists because the restaurant fork passed -2 as a movement and turned a
# shelf of 50 into -2, which looked like a successful write. A comment alone does
# not stop the next caller, so the behaviour is checked here: this fails if the
# function ever starts treating its argument as a delta, if it accepts a negative
# result, or if another path writes one behind its back.
set -eu
: "${PGHOST:=127.0.0.1}"; export PGHOST
: "${PGUSER:=postgres}"; export PGUSER
: "${PGPASSWORD:=postgres}"; export PGPASSWORD

ORG=org_stockcontract
PRO=pro_stockcontract
LEG=prd_stockcontract_legacy
# a real member of a real company, for the path that checks membership
DEMO_ORG=org_f657562482c84a68
DEMO_USER=$(psql -qtA -d postgres -c "SELECT user_id FROM public.ns_members WHERE org_id = '$DEMO_ORG' AND role = 'owner' LIMIT 1;")
DEMO_PRO=pro_stockcontract_demo

q() { psql -qtA -d postgres -v ON_ERROR_STOP=1 -c "$1"; }

# every probe runs inside one transaction that is rolled back, so no company keeps
# a row and nothing is left behind
out=$(psql -qtA -d postgres -v ON_ERROR_STOP=0 <<SQL 2>&1
BEGIN;

-- ---------- the function itself, on a company of its own ----------
INSERT INTO public.ns_catalog_products (id, org_id, sku, name, cost, price, min_stock, is_service)
VALUES ('$PRO', '$ORG', 'SC-1', 'صنف اختبار', 0, 0, 0, false);

-- 1. it sets: 50 then 40 leaves 40, not 10
SELECT public.ns_product_stock_apply('$ORG', '$PRO', 'main', 50);
SELECT public.ns_product_stock_apply('$ORG', '$PRO', 'main', 40);
SELECT 'set_is_40=' || (qty = 40) FROM public.ns_product_stock WHERE product_id = '$PRO' AND branch_id = 'main';

-- 2. a negative result is refused, and the row is untouched
DO \$\$
BEGIN
  PERFORM public.ns_product_stock_apply('$ORG', '$PRO', 'main', -1);
  RAISE EXCEPTION 'negative stock was accepted';
EXCEPTION WHEN check_violation THEN
  RAISE NOTICE 'function refused';
END \$\$;
SELECT 'after_negative_is_40=' || (qty = 40) FROM public.ns_product_stock WHERE product_id = '$PRO' AND branch_id = 'main';

-- 3. the table itself refuses a direct write below zero, for a caller that goes
--    through no function at all
DO \$\$
BEGIN
  INSERT INTO public.ns_product_stock (id, org_id, product_id, branch_id, qty)
  VALUES (gen_random_uuid(), '$ORG', '$PRO', 'other', -2);
  RAISE EXCEPTION 'table accepted negative stock';
EXCEPTION WHEN check_violation THEN
  RAISE NOTICE 'table refused';
END \$\$;

-- 4. the product trigger hands over the row's own absolute quantities
INSERT INTO public.ns_products (id, user_id, org_id, data)
VALUES ('$LEG', '$DEMO_USER', '$ORG', jsonb_build_object('id', '$LEG', 'name', 'صنف قديم', 'branchStock', jsonb_build_object('main', '35')));
SELECT 'trigger_is_35=' || (qty = 35) FROM public.ns_product_stock WHERE product_id = '$LEG' AND branch_id = 'main';

-- ---------- the product path, as a real member of a real company ----------
SET LOCAL request.jwt.claims = '{"sub":"$DEMO_USER","role":"authenticated"}';
SELECT 'upsert_map=' || public.ns_product_upsert(
  jsonb_build_object('id', '$DEMO_PRO', 'name', 'صنف اختبار', 'branchStock', jsonb_build_object('main', -5)), '$DEMO_ORG', 'main')::text;
SELECT 'upsert_single=' || public.ns_product_upsert(
  jsonb_build_object('id', '$DEMO_PRO', 'name', 'صنف اختبار', 'stock', -3), '$DEMO_ORG', 'main')::text;
SELECT 'upsert_ok=' || public.ns_product_upsert(
  jsonb_build_object('id', '$DEMO_PRO', 'name', 'صنف اختبار', 'branchStock', jsonb_build_object('main', 7)), '$DEMO_ORG', 'main')::text;
SELECT 'upsert_stock_is_7=' || (qty = 7) FROM public.ns_product_stock WHERE product_id = '$DEMO_PRO' AND branch_id = 'main';

-- 5. the caller that holds a movement still lands the right number: a sale of 2
--    from a shelf takes 2 off it, it does not set the shelf to 2
DO \$\$
DECLARE v_pro text; v_br text; v_before numeric; r jsonb;
BEGIN
  SELECT product_id, branch_id, qty INTO v_pro, v_br, v_before
    FROM public.ns_product_stock
   WHERE org_id = '$DEMO_ORG' AND qty >= 5
   ORDER BY product_id, branch_id LIMIT 1;
  r := public.ns_apply_op(jsonb_build_object(
        'orgId', '$DEMO_ORG',
        'opId', 'op_stockcontract_' || replace(gen_random_uuid()::text, '-', ''),
        'deltas', jsonb_build_array(jsonb_build_object('p', v_pro, 'b', v_br, 'd', -2))));
  RAISE NOTICE 'apply_op=%', r::text;
  RAISE NOTICE 'delta_moved_by_2=%', ((SELECT qty FROM public.ns_product_stock WHERE product_id = v_pro AND branch_id = v_br) = v_before - 2);
END \$\$;

ROLLBACK;
SQL
)

fail=0
check() { echo "$out" | grep -q "$1" || { echo "stock-apply-contract: FAILED — $2"; fail=1; }; }
check '^set_is_40=true$'             '50 then 40 did not leave 40 (the function applied a movement)'
check 'function refused'             'the function accepted a negative result'
check '^after_negative_is_40=true$'  'the refused write changed the row'
check 'table refused'                'the table check did not stop a direct negative write'
check '"error": "negative_stock"'    'the product path accepted a negative quantity'
check '^upsert_stock_is_7=true$'     'the product path no longer writes a valid quantity'
check '"ok": true'                   'the product path refused a valid product'
check 'delta_moved_by_2=t'        'a sale of 2 did not take exactly 2 off the shelf'

# nothing left behind, whatever happened above
left=$(q "SELECT (SELECT count(*) FROM public.ns_product_stock WHERE product_id IN ('$PRO','$LEG','$DEMO_PRO')) + (SELECT count(*) FROM public.ns_catalog_products WHERE id IN ('$PRO','$DEMO_PRO'));")
[ "$left" = "0" ] || { echo "stock-apply-contract: FAILED — $left probe rows survived the rollback"; fail=1; }

[ "$fail" = "0" ] && echo "stock-apply-contract: OK — stock is set, never below zero, on every path"
exit "$fail"
