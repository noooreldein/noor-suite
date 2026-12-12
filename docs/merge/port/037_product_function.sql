-- A product is a catalogue row and a stock row per branch, and they move together.
--
-- The app writes the product into the JSONB collection and a trigger copies it
-- into ns_catalog_products and ns_product_stock. That works, but it means the
-- truth is still the JSON: two writers, one of them a trigger, and a product
-- whose stock disagrees with its branch map is exactly the drift 012 was written
-- to stop.
--
-- This function writes both from one call. The catalogue row takes the facts; the
-- stock rows come from the app's branch map when it sends one, or from a single
-- figure against the branch it is working in when it sends that instead.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_product_upsert(p_e jsonb, p_org text, p_branch text DEFAULT NULL)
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

GRANT EXECUTE ON FUNCTION public.ns_product_upsert(jsonb, text, text) TO authenticated;

COMMIT;
