-- Stock is set, not added: say so, and refuse a shelf below zero.
--
-- ns_product_stock_apply writes the quantity a branch should hold. Both callers
-- pass an absolute figure: ns_apply_op reads the current per-branch stock, adds
-- each movement and hands over the result, and the product trigger hands over the
-- product row's own branch map. So this is not a live defect in the Suite, but it
-- is a trap: the restaurant fork called it with -2 as a movement and turned a
-- shelf of 50 into -2, which is exactly what a successful write of the wrong kind
-- looks like.
--
-- This pins the contract in the function's comment, refuses a negative result with
-- an error that says what to pass instead, refuses the same on the product upsert
-- path (which writes the stock rows itself), and adds a table check so a future
-- caller cannot walk past both.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_product_stock_apply(p_org text, p_product text, p_branch text, p_qty numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
BEGIN
  -- p_qty is the quantity the branch should hold after this write, not a movement.
  -- A caller that holds a movement adds it to the current quantity first, which is
  -- what ns_apply_op does before it calls this; passing the movement itself would
  -- set the shelf to the size of the sale.
  IF p_qty IS NOT NULL AND p_qty < 0 THEN
    RAISE EXCEPTION 'stock cannot be set below zero: product % in branch % would become %', p_product, COALESCE(p_branch, 'main'), p_qty
      USING ERRCODE = '23514',
            HINT = 'Pass the resulting quantity (current + movement), not the movement.';
  END IF;
  INSERT INTO public.ns_product_stock (org_id, product_id, branch_id, qty)
  VALUES (p_org, p_product, COALESCE(p_branch, 'main'), p_qty)
  ON CONFLICT (product_id, branch_id) DO UPDATE SET qty = EXCLUDED.qty, updated_at = now();
END;
$function$;

CREATE OR REPLACE FUNCTION public.ns_product_upsert(p_e jsonb, p_org text, p_branch text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_id text;
  v_branch text;
  v_qty numeric;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM ns_orgs_with_roles(ARRAY['owner', 'manager', 'warehouse', 'accountant']) o
    WHERE o = p_org
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;

  -- the catalogue is keyed by text, like the app's own ids: keep the id the app
  -- made, and mint one only when there is none
  v_id := COALESCE(NULLIF(p_e->>'id', ''), 'pro_' || replace(gen_random_uuid()::text, '-', ''));

  -- the same rule as the payroll run: a row that exists in another company is
  -- refused rather than overwritten
  IF EXISTS (SELECT 1 FROM ns_catalog_products p WHERE p.id = v_id AND p.org_id <> p_org) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'id_belongs_to_another_company');
  END IF;

  INSERT INTO ns_catalog_products
    (id, org_id, sku, name, category, unit, pack_unit, barcode, cost, price, min_stock, is_service)
  VALUES
    (v_id, p_org, p_e->>'sku', COALESCE(p_e->>'name', ''), p_e->>'category', p_e->>'unit',
     p_e->'packUnit', p_e->>'barcode',
     COALESCE((p_e->>'cost')::numeric, 0), COALESCE((p_e->>'price')::numeric, 0),
     COALESCE((p_e->>'minStock')::numeric, 0), COALESCE((p_e->>'isService')::boolean, false))
  ON CONFLICT (id) DO UPDATE SET
    sku = EXCLUDED.sku, name = EXCLUDED.name, category = EXCLUDED.category,
    unit = EXCLUDED.unit, pack_unit = EXCLUDED.pack_unit, barcode = EXCLUDED.barcode,
    cost = EXCLUDED.cost, price = EXCLUDED.price, min_stock = EXCLUDED.min_stock,
    is_service = EXCLUDED.is_service, updated_at = now();

  -- stock: the app sends a branch map when it knows one, or a single figure for
  -- the branch it is working in. Either way the rows are replaced, not merged, so
  -- a quantity removed from the app is removed here too.
  -- a quantity below zero is refused here for the same reason the stock function
  -- refuses it: this payload carries an absolute quantity, and no path in the app
  -- sells stock the company does not have
  IF p_e ? 'branchStock' AND jsonb_typeof(p_e->'branchStock') = 'object'
     AND EXISTS (SELECT 1 FROM jsonb_each_text(p_e->'branchStock') x
                  WHERE COALESCE(NULLIF(x.value, '')::numeric, 0) < 0) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'negative_stock',
                              'msg', 'لا يمكن أن يكون المخزون أقل من صفر');
  END IF;
  IF p_e ? 'stock' AND (p_e->>'stock') IS NOT NULL AND COALESCE((p_e->>'stock')::numeric, 0) < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'negative_stock',
                              'msg', 'لا يمكن أن يكون المخزون أقل من صفر');
  END IF;
  IF p_e ? 'branchStock' AND jsonb_typeof(p_e->'branchStock') = 'object' THEN
    DELETE FROM ns_product_stock
     WHERE org_id = p_org AND product_id = v_id
       AND branch_id NOT IN (SELECT jsonb_object_keys(p_e->'branchStock'));
    FOR v_branch IN SELECT jsonb_object_keys(p_e->'branchStock') LOOP
      v_qty := COALESCE((p_e->'branchStock'->>v_branch)::numeric, 0);
      INSERT INTO ns_product_stock (id, org_id, product_id, branch_id, qty)
      VALUES (gen_random_uuid(), p_org, v_id::text, v_branch, v_qty)
      ON CONFLICT (product_id, branch_id) DO UPDATE SET qty = EXCLUDED.qty, updated_at = now();
    END LOOP;
  ELSIF p_e ? 'stock' AND (p_e->>'stock') IS NOT NULL AND COALESCE(p_branch, '') <> '' THEN
    INSERT INTO ns_product_stock (id, org_id, product_id, branch_id, qty)
    VALUES (gen_random_uuid(), p_org, v_id::text, p_branch, COALESCE((p_e->>'stock')::numeric, 0))
    ON CONFLICT (product_id, branch_id) DO UPDATE SET qty = EXCLUDED.qty, updated_at = now();
  END IF;

  RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$function$;

COMMENT ON FUNCTION public.ns_product_stock_apply(text, text, text, numeric) IS
'Set one product''s stock in one branch to p_qty. This is an absolute quantity, not a movement: 50 then 40 leaves 40. A caller holding a movement adds it to the current quantity first, as ns_apply_op does. A negative result is refused.';

-- the table check is the backstop for a caller that goes through neither function;
-- NOT VALID so a company whose old data already holds a negative row can still
-- install, while every new write is checked
ALTER TABLE public.ns_product_stock DROP CONSTRAINT IF EXISTS ns_product_stock_qty_nonneg;
ALTER TABLE public.ns_product_stock ADD CONSTRAINT ns_product_stock_qty_nonneg CHECK (qty >= 0) NOT VALID;

COMMIT;
