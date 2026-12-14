-- A purchase order is a header plus its lines, and the two must land together.
--
-- The screen writes the order into the JSONB blob and a trigger copies it into
-- ns_purchase_order_docs and ns_purchase_order_lines. That copy is one
-- transaction, but nothing checked what it copied: an order could say 12,000 and
-- carry lines adding up to 9,000, or carry a line pointing at another company's
-- product, and every screen would agree with the wrong number. The journal and
-- the payroll run already go through one function for the same reason. This is
-- the purchase order's.
--
-- The function is the only way to write an order: it validates the lines,
-- refuses a total that is not the total of its lines, refuses a product that is
-- not this company's, and then writes the row the sync trigger already knows how
-- to spread. The trigger stays because the read path is the typed tables.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_purchase_order_upsert(p_order jsonb, p_org text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_id     text;
  v_line   jsonb;
  v_pos    integer := 0;
  v_sum    numeric := 0;
  v_items  jsonb;
  v_data   jsonb;
  v_status text;
BEGIN
  -- the caller must belong to the company, in a role that may buy
  IF NOT EXISTS (
    SELECT 1 FROM ns_orgs_with_roles(ARRAY['owner', 'manager', 'warehouse', 'accountant']) o
    WHERE o = p_org
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_allowed');
  END IF;

  v_id     := COALESCE(NULLIF(p_order->>'id', ''), 'po_' || replace(gen_random_uuid()::text, '-', ''));
  v_items  := COALESCE(p_order->'items', '[]'::jsonb);
  v_status := COALESCE(NULLIF(p_order->>'status', ''), 'draft');

  -- the order table is keyed by id alone, so an upsert could otherwise land on
  -- a row that belongs to another company. Refuse rather than overwrite.
  IF EXISTS (SELECT 1 FROM ns_purchase_orders r WHERE r.id = v_id AND r.org_id <> p_org) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'id_belongs_to_another_company');
  END IF;

  -- an order that says it has gone to the supplier, with nothing on it, is not
  -- an order: it is a row that will never receive anything
  IF jsonb_array_length(v_items) = 0 AND v_status IN ('ordered', 'received') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_lines', 'status', v_status);
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    v_pos := v_pos + 1;

    IF COALESCE((v_line->>'qty')::numeric, 0) <= 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'line_qty_not_positive', 'position', v_pos);
    END IF;

    IF COALESCE((v_line->>'cost')::numeric, 0) < 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'line_cost_negative', 'position', v_pos);
    END IF;

    -- every line's product must be this company's catalogue row: a line naming
    -- another company's product is a wrong total nobody can explain later
    IF NULLIF(v_line->>'productId', '') IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM ns_catalog_products p
      WHERE p.id = v_line->>'productId' AND p.org_id = p_org
    ) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'unknown_product',
                                'position', v_pos, 'product_id', v_line->>'productId');
    END IF;

    v_sum := v_sum + round(COALESCE((v_line->>'qty')::numeric, 0)
                           * COALESCE((v_line->>'cost')::numeric, 0), 2);
  END LOOP;

  -- the total the header carries must be the total of its lines, to the piastre
  IF p_order ? 'total' AND NULLIF(p_order->>'total', '') IS NOT NULL
     AND abs(COALESCE((p_order->>'total')::numeric, 0) - v_sum) > 0.01 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'total_mismatch',
                              'total', (p_order->>'total')::numeric, 'lines_total', v_sum);
  END IF;

  -- the stored total is the one the lines add up to, never the one the caller
  -- sent: the header and the lines cannot disagree if only one of them is kept
  v_data := p_order || jsonb_build_object(
    'id', v_id, 'items', v_items, 'total', v_sum, 'status', v_status);

  INSERT INTO ns_purchase_orders (id, user_id, org_id, data)
  VALUES (v_id, auth.uid(), p_org, v_data)
  ON CONFLICT (id) DO UPDATE SET
    data = EXCLUDED.data,
    updated_at = now();

  RETURN jsonb_build_object('ok', true, 'id', v_id, 'lines', v_pos,
                            'total', v_sum, 'status', v_status);
END;
$function$;

GRANT EXECUTE ON FUNCTION public.ns_purchase_order_upsert(jsonb, text) TO authenticated;

-- A delete has to reach the table the screen reads.
--
-- The screen lists ns_purchase_order_docs, but the delete removed the JSONB row
-- and the sync trigger only fires on INSERT and UPDATE. So a deleted order stayed
-- on the list, and the next person to open the page saw an order the company had
-- already thrown away. The same shape was caught on stock moves; this is the
-- purchase order's copy of it.
CREATE OR REPLACE FUNCTION public.ns_purchase_orders_delete_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  DELETE FROM public.ns_purchase_order_docs
  WHERE id = COALESCE(OLD.data->>'id', OLD.id) AND org_id = OLD.org_id;
  RETURN OLD;
END;
$function$;

DROP TRIGGER IF EXISTS ns_purchase_orders_delete_trg ON public.ns_purchase_orders;
CREATE TRIGGER ns_purchase_orders_delete_trg AFTER DELETE ON public.ns_purchase_orders
  FOR EACH ROW EXECUTE FUNCTION ns_purchase_orders_delete_sync();

COMMIT;
