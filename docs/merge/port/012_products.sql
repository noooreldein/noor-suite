-- ---------------------------------------------------------------------------
-- 012 — the product row
--
-- The product carried its stock in JSONB, and its total drifted from the branch
-- map it was supposed to summarise (30 products disagreed). The row keeps the
-- catalogue facts; the quantity lives in ns_product_stock, one row per branch,
-- and the total is derived from it rather than stored.
--
-- This slice adds the table, backfills it and keeps it true from the JSONB with
-- a trigger, so the app can start reading it before anything changes the write
-- path. Selling keeps working through the old path until the next slice.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ns_catalog_products (
  id         text PRIMARY KEY,
  org_id     text NOT NULL,
  user_id    uuid,
  sku        text,
  name       text NOT NULL DEFAULT '',
  category   text,
  unit       text,
  pack_unit  text,
  barcode    text,
  cost       numeric(14,2) NOT NULL DEFAULT 0,
  price      numeric(14,2) NOT NULL DEFAULT 0,
  min_stock  numeric(14,3) NOT NULL DEFAULT 0,
  is_service boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ns_catalog_products_org_idx ON public.ns_catalog_products (org_id, name);
CREATE INDEX IF NOT EXISTS ns_catalog_products_sku_idx ON public.ns_catalog_products (org_id, sku);

ALTER TABLE public.ns_catalog_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_catalog_products FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_catalog_products_read ON public.ns_catalog_products;
CREATE POLICY ns_catalog_products_read ON public.ns_catalog_products FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_catalog_products_write ON public.ns_catalog_products;
CREATE POLICY ns_catalog_products_write ON public.ns_catalog_products FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','warehouse'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','warehouse'])));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_catalog_products TO authenticated;

INSERT INTO public.ns_catalog_products (id, org_id, user_id, sku, name, category, unit, pack_unit, barcode, cost, price, min_stock, created_at, updated_at)
SELECT COALESCE(p.data->>'id', p.id), p.org_id, p.user_id,
       NULLIF(p.data->>'sku', ''), COALESCE(p.data->>'name', ''),
       NULLIF(p.data->>'category', ''), NULLIF(p.data->>'unit', ''), NULLIF(p.data->>'packUnit', ''),
       NULLIF(p.data->>'barcode', ''),
       COALESCE(NULLIF(p.data->>'cost', '')::numeric, 0),
       COALESCE(NULLIF(p.data->>'price', '')::numeric, 0),
       COALESCE(NULLIF(p.data->>'minStock', '')::numeric, 0),
       COALESCE(NULLIF(p.data->>'createdAt', '')::timestamptz, p.created_at, now()),
       COALESCE(p.updated_at, p.created_at, now())
FROM public.ns_products p
WHERE p.data ? 'id'
ON CONFLICT (id) DO NOTHING;

-- keep the row true from the JSONB while the write path is still the old one
CREATE OR REPLACE FUNCTION public.ns_products_sync_catalog() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.org_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.ns_catalog_products (id, org_id, user_id, sku, name, category, unit, pack_unit, barcode, cost, price, min_stock, created_at, updated_at)
  VALUES (COALESCE(NEW.data->>'id', NEW.id), NEW.org_id, NEW.user_id,
          NULLIF(NEW.data->>'sku', ''), COALESCE(NEW.data->>'name', ''),
          NULLIF(NEW.data->>'category', ''), NULLIF(NEW.data->>'unit', ''), NULLIF(NEW.data->>'packUnit', ''),
          NULLIF(NEW.data->>'barcode', ''),
          COALESCE(NULLIF(NEW.data->>'cost', '')::numeric, 0),
          COALESCE(NULLIF(NEW.data->>'price', '')::numeric, 0),
          COALESCE(NULLIF(NEW.data->>'minStock', '')::numeric, 0),
          COALESCE(NULLIF(NEW.data->>'createdAt', '')::timestamptz, NEW.created_at, now()),
          now())
  ON CONFLICT (id) DO UPDATE SET
    sku = EXCLUDED.sku, name = EXCLUDED.name, category = EXCLUDED.category, unit = EXCLUDED.unit,
    pack_unit = EXCLUDED.pack_unit, barcode = EXCLUDED.barcode, cost = EXCLUDED.cost,
    price = EXCLUDED.price, min_stock = EXCLUDED.min_stock, updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ns_products_sync_catalog_trg ON public.ns_products;
CREATE TRIGGER ns_products_sync_catalog_trg AFTER INSERT OR UPDATE OF data ON public.ns_products
  FOR EACH ROW EXECUTE FUNCTION public.ns_products_sync_catalog();

-- the catalogue with its stock, one row per product, total derived from branches
CREATE OR REPLACE FUNCTION public.ns_catalog(p_search text DEFAULT NULL, p_limit integer DEFAULT 500)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.ns_catalog_products WHERE org_id IN (SELECT public.ns_my_orgs())),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', c.id, 'sku', c.sku, 'name', c.name, 'category', c.category, 'unit', c.unit,
        'packUnit', c.pack_unit, 'barcode', c.barcode, 'cost', c.cost, 'price', c.price,
        'minStock', c.min_stock, 'isService', c.is_service,
        'stock', COALESCE((SELECT SUM(s.qty) FROM public.ns_product_stock s WHERE s.product_id = c.id), 0),
        'branchStock', COALESCE((SELECT jsonb_object_agg(s.branch_id, s.qty) FROM public.ns_product_stock s WHERE s.product_id = c.id), '{}'::jsonb)
      ) ORDER BY c.name)
      FROM (SELECT * FROM public.ns_catalog_products
            WHERE org_id IN (SELECT public.ns_my_orgs())
              AND (p_search IS NULL OR p_search = '' OR name ILIKE '%' || p_search || '%' OR sku ILIKE '%' || p_search || '%')
            ORDER BY name LIMIT greatest(p_limit, 1)) c), '[]'::jsonb)
  );
$$;
REVOKE ALL ON FUNCTION public.ns_catalog(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_catalog(text, integer) TO authenticated;
