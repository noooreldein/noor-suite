-- ---------------------------------------------------------------------------
-- 015 — purchase orders: header plus lines
--
-- Same shape of work as the invoice. The order carries its supplier, its own
-- number, the expected date, the total and its approval; the items are lines.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ns_purchase_order_docs (
  id            text PRIMARY KEY,
  org_id        text NOT NULL,
  user_id       uuid,
  order_no      text,
  supplier_id   text,
  status        text,
  ordered_on    date,
  expected_on   date,
  total         numeric(14,2) NOT NULL DEFAULT 0,
  notes         text,
  approved_by   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ns_purchase_order_docs_org_idx ON public.ns_purchase_order_docs (org_id, ordered_on DESC);
CREATE INDEX IF NOT EXISTS ns_purchase_order_docs_status_idx ON public.ns_purchase_order_docs (org_id, status);

CREATE TABLE IF NOT EXISTS public.ns_purchase_order_lines (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     text NOT NULL,
  order_id   text NOT NULL REFERENCES public.ns_purchase_order_docs(id) ON DELETE CASCADE,
  position   integer NOT NULL DEFAULT 0,
  product_id text,
  name       text NOT NULL DEFAULT '',
  qty        numeric(14,3) NOT NULL DEFAULT 0,
  cost       numeric(14,2) NOT NULL DEFAULT 0,
  unit       text,
  factor     numeric(14,3),
  base_qty   numeric(14,3),
  line_total numeric(14,2) GENERATED ALWAYS AS (round(qty * cost, 2)) STORED
);
CREATE INDEX IF NOT EXISTS ns_purchase_order_lines_order_idx ON public.ns_purchase_order_lines (order_id, position);

ALTER TABLE public.ns_purchase_order_docs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_purchase_order_docs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_purchase_order_docs_read ON public.ns_purchase_order_docs;
CREATE POLICY ns_purchase_order_docs_read ON public.ns_purchase_order_docs FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_purchase_order_docs_write ON public.ns_purchase_order_docs;
CREATE POLICY ns_purchase_order_docs_write ON public.ns_purchase_order_docs FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','warehouse','accountant'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','warehouse','accountant'])));

ALTER TABLE public.ns_purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_purchase_order_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_purchase_order_lines_read ON public.ns_purchase_order_lines;
CREATE POLICY ns_purchase_order_lines_read ON public.ns_purchase_order_lines FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_purchase_order_lines_write ON public.ns_purchase_order_lines;
CREATE POLICY ns_purchase_order_lines_write ON public.ns_purchase_order_lines FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','warehouse','accountant'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','warehouse','accountant'])));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_purchase_order_docs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_purchase_order_lines TO authenticated;

INSERT INTO public.ns_purchase_order_docs (id, org_id, user_id, order_no, supplier_id, status, ordered_on, expected_on, total, notes, approved_by, created_at, updated_at)
SELECT COALESCE(o.data->>'id', o.id), o.org_id, o.user_id,
       NULLIF(o.data->>'number', ''), NULLIF(o.data->>'supplierId', ''), NULLIF(o.data->>'status', ''),
       NULLIF(o.data->>'date', '')::date, NULLIF(o.data->>'expectedDate', '')::date,
       COALESCE(NULLIF(o.data->>'total', '')::numeric, 0), NULLIF(o.data->>'notes', ''),
       NULLIF(o.data->>'approvedBy', ''),
       COALESCE(NULLIF(o.data->>'createdAt', '')::timestamptz, o.created_at, now()),
       COALESCE(o.updated_at, o.created_at, now())
FROM public.ns_purchase_orders o
WHERE o.data ? 'id'
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.ns_purchase_order_lines (org_id, order_id, position, product_id, name, qty, cost, unit, factor, base_qty)
SELECT o.org_id, o.id, (l.ord - 1), NULLIF(l.line->>'productId', ''), COALESCE(l.line->>'name', ''),
       COALESCE(NULLIF(l.line->>'qty', '')::numeric, 0), COALESCE(NULLIF(l.line->>'cost', '')::numeric, 0),
       NULLIF(l.line->>'unit', ''), NULLIF(l.line->>'factor', '')::numeric, NULLIF(l.line->>'baseQty', '')::numeric
FROM public.ns_purchase_orders o,
     jsonb_array_elements(COALESCE(o.data->'items', '[]'::jsonb)) WITH ORDINALITY AS l(line, ord)
WHERE NOT EXISTS (SELECT 1 FROM public.ns_purchase_order_lines x WHERE x.order_id = o.id);

-- keep it true from the JSONB while the write path is still the old one
CREATE OR REPLACE FUNCTION public.ns_purchase_orders_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.org_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.ns_purchase_order_docs (id, org_id, user_id, order_no, supplier_id, status, ordered_on, expected_on, total, notes, approved_by, created_at, updated_at)
  VALUES (COALESCE(NEW.data->>'id', NEW.id), NEW.org_id, NEW.user_id,
          NULLIF(NEW.data->>'number', ''), NULLIF(NEW.data->>'supplierId', ''), NULLIF(NEW.data->>'status', ''),
          NULLIF(NEW.data->>'date', '')::date, NULLIF(NEW.data->>'expectedDate', '')::date,
          COALESCE(NULLIF(NEW.data->>'total', '')::numeric, 0), NULLIF(NEW.data->>'notes', ''),
          NULLIF(NEW.data->>'approvedBy', ''),
          COALESCE(NULLIF(NEW.data->>'createdAt', '')::timestamptz, NEW.created_at, now()), now())
  ON CONFLICT (id) DO UPDATE SET
    order_no = EXCLUDED.order_no, supplier_id = EXCLUDED.supplier_id, status = EXCLUDED.status,
    ordered_on = EXCLUDED.ordered_on, expected_on = EXCLUDED.expected_on, total = EXCLUDED.total,
    notes = EXCLUDED.notes, approved_by = EXCLUDED.approved_by, updated_at = now();

  DELETE FROM public.ns_purchase_order_lines WHERE order_id = COALESCE(NEW.data->>'id', NEW.id);
  INSERT INTO public.ns_purchase_order_lines (org_id, order_id, position, product_id, name, qty, cost, unit, factor, base_qty)
  SELECT NEW.org_id, COALESCE(NEW.data->>'id', NEW.id), (l.ord - 1), NULLIF(l.line->>'productId', ''),
         COALESCE(l.line->>'name', ''), COALESCE(NULLIF(l.line->>'qty', '')::numeric, 0),
         COALESCE(NULLIF(l.line->>'cost', '')::numeric, 0), NULLIF(l.line->>'unit', ''),
         NULLIF(l.line->>'factor', '')::numeric, NULLIF(l.line->>'baseQty', '')::numeric
  FROM jsonb_array_elements(COALESCE(NEW.data->'items', '[]'::jsonb)) WITH ORDINALITY AS l(line, ord);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ns_purchase_orders_sync_trg ON public.ns_purchase_orders;
CREATE TRIGGER ns_purchase_orders_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_purchase_orders
  FOR EACH ROW EXECUTE FUNCTION public.ns_purchase_orders_sync();
