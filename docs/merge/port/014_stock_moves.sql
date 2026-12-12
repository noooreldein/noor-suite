-- ---------------------------------------------------------------------------
-- 014 — stock movements as rows
--
-- The movement log is the history the stock table is the running total of. It
-- lived in JSONB, so "where did this quantity come from" could only be answered
-- by loading the whole collection. Append-only: a movement is never edited, only
-- added, and the stock rows are its running total.
--
-- Two names appear in the data: `qty` (the signed quantity, 16,513 rows) and
-- `delta` (the older name, 239 rows), and `branchId`/`branch` likewise. The row
-- keeps one column for each pair and the reader takes whichever is present, so
-- no movement is lost to a rename.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ns_stock_movements (
  id          text PRIMARY KEY,
  org_id      text NOT NULL,
  user_id     uuid,
  product_id  text,
  branch_id   text,
  qty         numeric(14,3) NOT NULL DEFAULT 0,
  move_type   text,
  ref         text,
  moved_on    date,
  name        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ns_stock_movements_org_date_idx ON public.ns_stock_movements (org_id, moved_on DESC);
CREATE INDEX IF NOT EXISTS ns_stock_movements_product_idx ON public.ns_stock_movements (org_id, product_id);

ALTER TABLE public.ns_stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_stock_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_stock_movements_read ON public.ns_stock_movements;
CREATE POLICY ns_stock_movements_read ON public.ns_stock_movements FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_stock_movements_write ON public.ns_stock_movements;
CREATE POLICY ns_stock_movements_write ON public.ns_stock_movements FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','cashier','warehouse','sales'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','cashier','warehouse','sales'])));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_stock_movements TO authenticated;

INSERT INTO public.ns_stock_movements (id, org_id, user_id, product_id, branch_id, qty, move_type, ref, moved_on, name, created_at)
SELECT COALESCE(m.data->>'id', m.id), m.org_id, m.user_id,
       NULLIF(m.data->>'productId', ''),
       COALESCE(NULLIF(m.data->>'branchId', ''), NULLIF(m.data->>'branch', ''), 'main'),
       COALESCE(NULLIF(m.data->>'qty', '')::numeric, NULLIF(m.data->>'delta', '')::numeric, 0),
       NULLIF(m.data->>'type', ''), NULLIF(m.data->>'ref', ''),
       NULLIF(m.data->>'date', '')::date, NULLIF(m.data->>'name', ''),
       COALESCE(NULLIF(m.data->>'createdAt', '')::timestamptz, m.created_at, now())
FROM public.ns_stock_moves m
WHERE m.data ? 'id'
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.ns_stock_moves_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.org_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.ns_stock_movements (id, org_id, user_id, product_id, branch_id, qty, move_type, ref, moved_on, name, created_at)
  VALUES (COALESCE(NEW.data->>'id', NEW.id), NEW.org_id, NEW.user_id,
          NULLIF(NEW.data->>'productId', ''),
          COALESCE(NULLIF(NEW.data->>'branchId', ''), NULLIF(NEW.data->>'branch', ''), 'main'),
          COALESCE(NULLIF(NEW.data->>'qty', '')::numeric, NULLIF(NEW.data->>'delta', '')::numeric, 0),
          NULLIF(NEW.data->>'type', ''), NULLIF(NEW.data->>'ref', ''),
          NULLIF(NEW.data->>'date', '')::date, NULLIF(NEW.data->>'name', ''),
          COALESCE(NULLIF(NEW.data->>'createdAt', '')::timestamptz, NEW.created_at, now()))
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ns_stock_moves_sync_trg ON public.ns_stock_moves;
CREATE TRIGGER ns_stock_moves_sync_trg AFTER INSERT ON public.ns_stock_moves
  FOR EACH ROW EXECUTE FUNCTION public.ns_stock_moves_sync();

-- the movement history a screen asks for, newest first
CREATE OR REPLACE FUNCTION public.ns_stock_history(p_product_id text DEFAULT NULL, p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.ns_stock_movements
               WHERE org_id IN (SELECT public.ns_my_orgs())
                 AND (p_product_id IS NULL OR product_id = p_product_id)),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'date', m.moved_on, 'productId', m.product_id,
               'branch', m.branch_id, 'qty', m.qty, 'type', m.move_type, 'ref', m.ref, 'name', m.name)
             ORDER BY m.moved_on DESC NULLS LAST, m.created_at DESC)
      FROM (SELECT * FROM public.ns_stock_movements
            WHERE org_id IN (SELECT public.ns_my_orgs())
              AND (p_product_id IS NULL OR product_id = p_product_id)
            ORDER BY moved_on DESC NULLS LAST, created_at DESC
            LIMIT greatest(p_limit, 1)) m), '[]'::jsonb)
  );
$$;
REVOKE ALL ON FUNCTION public.ns_stock_history(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_stock_history(text, integer) TO authenticated;
