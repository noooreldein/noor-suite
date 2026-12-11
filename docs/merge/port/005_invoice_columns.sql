-- ---------------------------------------------------------------------------
-- 005 — the sales and purchase invoice, out of JSONB and into columns
--
-- The JSONB invoice could not be indexed, joined or summed by the database, so
-- every report had to window it in the browser and every figure was a figure
-- about the window. This is its own shape, not a rename of the billing invoice
-- (ns_billing_invoices is project/subscription billing, a different object).
--
-- What moves, and where it goes:
--   kind, partner, branch, dates, money, status, note  -> ns_invoice_docs columns
--   items[]                                            -> ns_invoice_lines rows
--   etax (the e-invoice record and its serial)         -> ns_invoice_docs.etax
--   secret (the invoice's share token)                 -> ns_invoice_docs.secret
--   id                                                 -> ns_invoice_docs.id (the
--     reference the app and the print/QR already use; there is no separate
--     human document number in the app today, and inventing one would create a
--     second numbering that nothing else knows about)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ns_invoice_docs (
  id            text PRIMARY KEY,
  org_id        text NOT NULL,
  user_id       uuid,
  kind          text NOT NULL CHECK (kind IN ('sale', 'purchase', 'sale_return', 'return')),
  -- the issued number (INV-2026-000123), allocated by 006 at issue
  doc_no        text,
  partner_id    text,
  branch_id     text,
  doc_date      date,
  due_date      date,
  subtotal      numeric(14,2) NOT NULL DEFAULT 0,
  vat           numeric(14,2) NOT NULL DEFAULT 0,
  total         numeric(14,2) NOT NULL DEFAULT 0,
  collected     numeric(14,2) NOT NULL DEFAULT 0,
  status        text,
  note          text,
  payment_method text,
  shift_id      text,
  work_order_id text,
  secret        text,
  etax          jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ns_invoice_docs_org_date_idx  ON public.ns_invoice_docs (org_id, doc_date DESC);
CREATE INDEX IF NOT EXISTS ns_invoice_docs_org_kind_idx  ON public.ns_invoice_docs (org_id, kind, status, due_date);
CREATE INDEX IF NOT EXISTS ns_invoice_docs_partner_idx   ON public.ns_invoice_docs (org_id, partner_id);
CREATE INDEX IF NOT EXISTS ns_invoice_docs_branch_idx    ON public.ns_invoice_docs (org_id, branch_id);

CREATE TABLE IF NOT EXISTS public.ns_invoice_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      text NOT NULL,
  invoice_id  text NOT NULL REFERENCES public.ns_invoice_docs(id) ON DELETE CASCADE,
  position    integer NOT NULL DEFAULT 0,
  product_id  text,
  name        text NOT NULL DEFAULT '',
  qty         numeric(14,3) NOT NULL DEFAULT 0,
  price       numeric(14,2) NOT NULL DEFAULT 0,
  unit        text,
  factor      numeric(14,3),
  base_qty    numeric(14,3),
  cost        numeric(14,2),
  -- a work-order line marks its labour row with a flag, not an amount
  labor       boolean,
  line_total  numeric(14,2) GENERATED ALWAYS AS (round(qty * price, 2)) STORED
);

CREATE INDEX IF NOT EXISTS ns_invoice_lines_invoice_idx ON public.ns_invoice_lines (invoice_id, position);
CREATE INDEX IF NOT EXISTS ns_invoice_lines_org_prod_idx ON public.ns_invoice_lines (org_id, product_id);

-- ---- access: same rules as the collection it replaces ----------------------
ALTER TABLE public.ns_invoice_docs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_invoice_docs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_invoice_docs_read ON public.ns_invoice_docs;
CREATE POLICY ns_invoice_docs_read ON public.ns_invoice_docs FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_invoice_docs_insert ON public.ns_invoice_docs;
CREATE POLICY ns_invoice_docs_insert ON public.ns_invoice_docs FOR INSERT
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant','cashier','sales'])));
DROP POLICY IF EXISTS ns_invoice_docs_update ON public.ns_invoice_docs;
CREATE POLICY ns_invoice_docs_update ON public.ns_invoice_docs FOR UPDATE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant','cashier','sales'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant','cashier','sales'])));
DROP POLICY IF EXISTS ns_invoice_docs_delete ON public.ns_invoice_docs;
CREATE POLICY ns_invoice_docs_delete ON public.ns_invoice_docs FOR DELETE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager'])));

ALTER TABLE public.ns_invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_invoice_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_invoice_lines_read ON public.ns_invoice_lines;
CREATE POLICY ns_invoice_lines_read ON public.ns_invoice_lines FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_invoice_lines_insert ON public.ns_invoice_lines;
CREATE POLICY ns_invoice_lines_insert ON public.ns_invoice_lines FOR INSERT
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant','cashier','sales'])));
DROP POLICY IF EXISTS ns_invoice_lines_update ON public.ns_invoice_lines;
CREATE POLICY ns_invoice_lines_update ON public.ns_invoice_lines FOR UPDATE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant','cashier','sales'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant','cashier','sales'])));
DROP POLICY IF EXISTS ns_invoice_lines_delete ON public.ns_invoice_lines;
CREATE POLICY ns_invoice_lines_delete ON public.ns_invoice_lines FOR DELETE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager'])));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_invoice_docs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_invoice_lines TO authenticated;

-- ---- backfill from the JSONB collection (idempotent) -----------------------
INSERT INTO public.ns_invoice_docs (
  id, org_id, user_id, kind, partner_id, branch_id, doc_date, due_date,
  subtotal, vat, total, collected, status, note, payment_method, shift_id,
  work_order_id, secret, etax, created_at, updated_at)
SELECT i.id, i.org_id, i.user_id,
       COALESCE(NULLIF(i.data->>'kind', ''), 'sale'),
       NULLIF(i.data->>'partnerId', ''), NULLIF(i.data->>'branchId', ''),
       NULLIF(i.data->>'date', '')::date, NULLIF(i.data->>'dueDate', '')::date,
       COALESCE((i.data->>'subtotal')::numeric, 0),
       COALESCE((i.data->>'vat')::numeric, 0),
       COALESCE((i.data->>'total')::numeric, 0),
       COALESCE((i.data->>'collected')::numeric, 0),
       NULLIF(i.data->>'status', ''), i.data->>'note', i.data->>'paymentMethod',
       i.data->>'shiftId', i.data->>'workOrderId', i.data->>'secret', i.data->'etax',
       COALESCE(NULLIF(i.data->>'createdAt', '')::timestamptz, i.created_at),
       COALESCE(i.updated_at, i.created_at, now())
FROM public.ns_invoices i
WHERE i.data ? 'id'
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.ns_invoice_lines (
  org_id, invoice_id, position, product_id, name, qty, price, unit, factor, base_qty, cost, labor)
SELECT i.org_id, i.id, (it.ord - 1),
       NULLIF(it.line->>'productId', ''), COALESCE(it.line->>'name', ''),
       COALESCE((it.line->>'qty')::numeric, 0),
       COALESCE((it.line->>'price')::numeric, 0),
       it.line->>'unit',
       (it.line->>'factor')::numeric, (it.line->>'baseQty')::numeric,
       (it.line->>'cost')::numeric,
       CASE WHEN jsonb_typeof(it.line->'labor') = 'boolean' THEN (it.line->>'labor')::boolean ELSE NULL END
FROM public.ns_invoices i,
     jsonb_array_elements(COALESCE(i.data->'items', '[]'::jsonb)) WITH ORDINALITY AS it(line, ord)
WHERE NOT EXISTS (SELECT 1 FROM public.ns_invoice_lines l WHERE l.invoice_id = i.id);
