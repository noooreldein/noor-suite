-- ---------------------------------------------------------------------------
-- 011 — stock as rows, one row per product per branch
--
-- Stock lived inside the product's JSONB (branchStock), so it could not be
-- summed, joined or locked without reading the product row. The POS delta path
-- already locks that row, so this slice writes the same movement into a stock
-- table inside the same transaction: the two cannot disagree, and the table can
-- be trusted before anything reads from it.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ns_product_stock (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     text NOT NULL,
  product_id text NOT NULL,
  branch_id  text NOT NULL,
  qty        numeric(14,3) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, branch_id)
);
CREATE INDEX IF NOT EXISTS ns_product_stock_org_idx ON public.ns_product_stock (org_id, product_id);
CREATE INDEX IF NOT EXISTS ns_product_stock_branch_idx ON public.ns_product_stock (org_id, branch_id);

ALTER TABLE public.ns_product_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_product_stock FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_product_stock_read ON public.ns_product_stock;
CREATE POLICY ns_product_stock_read ON public.ns_product_stock FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_product_stock_write ON public.ns_product_stock;
CREATE POLICY ns_product_stock_write ON public.ns_product_stock FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','cashier','warehouse','sales'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','cashier','warehouse','sales'])));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_product_stock TO authenticated;

-- ---- backfill from the product JSONB --------------------------------------
INSERT INTO public.ns_product_stock (org_id, product_id, branch_id, qty)
SELECT p.org_id,
       COALESCE(p.data->>'id', p.id),
       COALESCE(bs.key, 'main'),
       COALESCE(NULLIF(bs.value, '')::numeric, 0)
FROM public.ns_products p
LEFT JOIN LATERAL jsonb_each_text(COALESCE(p.data->'branchStock', '{}'::jsonb)) AS bs ON true
WHERE p.data->>'id' IS NOT NULL
  AND COALESCE(bs.key, 'main') IS NOT NULL
ON CONFLICT (product_id, branch_id) DO NOTHING;

-- a product with no branch map still has a quantity: keep it on the main branch
INSERT INTO public.ns_product_stock (org_id, product_id, branch_id, qty)
SELECT p.org_id, p.data->>'id', 'main', COALESCE(NULLIF(p.data->>'stock', '')::numeric, 0)
FROM public.ns_products p
WHERE p.data ? 'id'
  AND NOT (p.data ? 'branchStock')
ON CONFLICT (product_id, branch_id) DO NOTHING;

-- ---- the delta path writes the same movement into the table ---------------
CREATE OR REPLACE FUNCTION public.ns_product_stock_apply(p_org text, p_product text, p_branch text, p_qty numeric)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.ns_product_stock (org_id, product_id, branch_id, qty)
  VALUES (p_org, p_product, COALESCE(p_branch, 'main'), p_qty)
  ON CONFLICT (product_id, branch_id) DO UPDATE SET qty = EXCLUDED.qty, updated_at = now();
$$;
REVOKE ALL ON FUNCTION public.ns_product_stock_apply(text, text, text, numeric) FROM PUBLIC, anon;

-- the stock totals the screens ask for
CREATE OR REPLACE FUNCTION public.ns_stock_totals()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'rows', (SELECT count(*) FROM public.ns_product_stock WHERE org_id IN (SELECT public.ns_my_orgs())),
    'qty', COALESCE((SELECT SUM(qty) FROM public.ns_product_stock WHERE org_id IN (SELECT public.ns_my_orgs())), 0),
    'by_branch', COALESCE((SELECT jsonb_object_agg(branch_id, qty) FROM (
        SELECT branch_id, SUM(qty) AS qty FROM public.ns_product_stock
        WHERE org_id IN (SELECT public.ns_my_orgs()) GROUP BY 1) b), '{}'::jsonb)
  );
$$;
REVOKE ALL ON FUNCTION public.ns_stock_totals() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_stock_totals() TO authenticated;

-- ---- every write to a product keeps its stock rows true --------------------
-- The delta path updates the stock table explicitly, but a product created or
-- edited through any other path (the product form, an import, a test) would
-- otherwise have no stock row at all. The trigger makes the table a function of
-- the product row, whatever wrote it.
CREATE OR REPLACE FUNCTION public.ns_products_sync_stock() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE bs record;
BEGIN
  -- a row with no company is a legacy global product: it has no tenant to
  -- write stock rows for
  IF NEW.org_id IS NULL THEN RETURN NEW; END IF;
  IF NEW.data ? 'branchStock' THEN
    FOR bs IN SELECT * FROM jsonb_each_text(NEW.data->'branchStock') AS x(k, v) LOOP
      PERFORM public.ns_product_stock_apply(NEW.org_id, COALESCE(NEW.data->>'id', NEW.id), bs.k, COALESCE(NULLIF(bs.v, '')::numeric, 0));
    END LOOP;
  ELSE
    PERFORM public.ns_product_stock_apply(NEW.org_id, COALESCE(NEW.data->>'id', NEW.id), 'main', COALESCE(NULLIF(NEW.data->>'stock', '')::numeric, 0));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ns_products_sync_stock_trg ON public.ns_products;
CREATE TRIGGER ns_products_sync_stock_trg AFTER INSERT OR UPDATE OF data ON public.ns_products
  FOR EACH ROW EXECUTE FUNCTION public.ns_products_sync_stock();

-- bring every existing product in line, once
INSERT INTO public.ns_product_stock (org_id, product_id, branch_id, qty)
SELECT p.org_id, COALESCE(p.data->>'id', p.id), COALESCE(bs.key, 'main'), COALESCE(NULLIF(bs.value, '')::numeric, 0)
FROM public.ns_products p
LEFT JOIN LATERAL jsonb_each_text(COALESCE(p.data->'branchStock', '{}'::jsonb)) AS bs ON true
WHERE p.data ? 'id' AND COALESCE(bs.key, 'main') IS NOT NULL
ON CONFLICT (product_id, branch_id) DO UPDATE SET qty = EXCLUDED.qty, updated_at = now();
