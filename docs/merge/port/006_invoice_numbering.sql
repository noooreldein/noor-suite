-- ---------------------------------------------------------------------------
-- 006 — a real invoice number: one series per company, per kind, per year
--
-- INV-2026-000123. The number is allocated by the database at issue, so two
-- cashiers at two branches cannot take the same one. A cancelled invoice keeps
-- its number and stays in the table; nothing in this design deletes a numbered
-- document, and a gap can only come from a cancellation that still exists and
-- says so.
-- ---------------------------------------------------------------------------

ALTER TABLE public.ns_invoice_docs ADD COLUMN IF NOT EXISTS doc_no text;

CREATE TABLE IF NOT EXISTS public.ns_invoice_series (
  org_id text NOT NULL,
  kind   text NOT NULL,
  year   integer NOT NULL,
  last   integer NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, kind, year)
);

ALTER TABLE public.ns_invoice_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_invoice_series FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_invoice_series_read ON public.ns_invoice_series;
CREATE POLICY ns_invoice_series_read ON public.ns_invoice_series FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
-- numbers are only ever taken through the allocator below
DROP POLICY IF EXISTS ns_invoice_series_write ON public.ns_invoice_series;
CREATE POLICY ns_invoice_series_write ON public.ns_invoice_series FOR ALL
  USING (false) WITH CHECK (false);
GRANT SELECT ON public.ns_invoice_series TO authenticated;

CREATE OR REPLACE FUNCTION public.ns_invoice_prefix(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_kind
    WHEN 'sale' THEN 'INV'
    WHEN 'purchase' THEN 'PUR'
    WHEN 'sale_return' THEN 'RET'
    WHEN 'return' THEN 'RET'
    ELSE 'DOC' END;
$$;

-- Takes the next number for this company/kind/year. The UPDATE ... RETURNING is
-- what makes it safe under concurrency: the row is locked for the length of the
-- statement, so two callers get two different numbers or one waits.
CREATE OR REPLACE FUNCTION public.ns_invoice_next_no(p_org text, p_kind text, p_year integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_last integer; v_prefix text := public.ns_invoice_prefix(p_kind);
BEGIN
  INSERT INTO public.ns_invoice_series (org_id, kind, year, last)
       VALUES (p_org, p_kind, p_year, 1)
  ON CONFLICT (org_id, kind, year)
    DO UPDATE SET last = public.ns_invoice_series.last + 1
    RETURNING last INTO v_last;
  RETURN v_prefix || '-' || p_year::text || '-' || lpad(v_last::text, 6, '0');
END;
$$;

REVOKE ALL ON FUNCTION public.ns_invoice_next_no(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_invoice_next_no(text, text, integer) TO authenticated;

-- a number is taken when the document is issued, never for a draft
CREATE OR REPLACE FUNCTION public.ns_invoice_docs_number() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.doc_no IS NULL AND COALESCE(NEW.status, '') <> 'draft' THEN
    NEW.doc_no := public.ns_invoice_next_no(NEW.org_id, NEW.kind, EXTRACT(YEAR FROM COALESCE(NEW.doc_date, CURRENT_DATE))::int);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ns_invoice_docs_number_trg ON public.ns_invoice_docs;
CREATE TRIGGER ns_invoice_docs_number_trg BEFORE INSERT ON public.ns_invoice_docs
  FOR EACH ROW EXECUTE FUNCTION public.ns_invoice_docs_number();

-- a numbered document is never deleted: cancellation is a state, not a delete
CREATE OR REPLACE FUNCTION public.ns_invoice_docs_no_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.doc_no IS NOT NULL THEN
    RAISE EXCEPTION 'invoice % carries number % — cancel it, do not delete it', OLD.id, OLD.doc_no
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS ns_invoice_docs_no_delete_trg ON public.ns_invoice_docs;
CREATE TRIGGER ns_invoice_docs_no_delete_trg BEFORE DELETE ON public.ns_invoice_docs
  FOR EACH ROW EXECUTE FUNCTION public.ns_invoice_docs_no_delete();

ALTER TABLE public.ns_invoice_docs ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE public.ns_invoice_docs ADD COLUMN IF NOT EXISTS cancel_reason text;
CREATE UNIQUE INDEX IF NOT EXISTS ns_invoice_docs_no_uq ON public.ns_invoice_docs (org_id, doc_no) WHERE doc_no IS NOT NULL;

-- cancelling keeps the number, the row and the audit trail
CREATE OR REPLACE FUNCTION public.ns_invoice_cancel(p_id text, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_row public.ns_invoice_docs; v_role text;
BEGIN
  SELECT * INTO v_row FROM public.ns_invoice_docs WHERE id = p_id FOR UPDATE;
  IF v_row.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'not_found'); END IF;
  SELECT m.role INTO v_role FROM public.ns_members m WHERE m.org_id = v_row.org_id AND m.user_id = auth.uid();
  IF v_role IS NULL OR v_role NOT IN ('owner','manager','accountant') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
  END IF;
  IF v_row.status = 'cancelled' THEN RETURN jsonb_build_object('ok', true, 'already', true, 'doc_no', v_row.doc_no); END IF;
  UPDATE public.ns_invoice_docs
     SET status = 'cancelled', cancelled_at = now(), cancel_reason = p_reason, updated_at = now()
   WHERE id = p_id;
  RETURN jsonb_build_object('ok', true, 'doc_no', v_row.doc_no);
END;
$$;
REVOKE ALL ON FUNCTION public.ns_invoice_cancel(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_invoice_cancel(text, text) TO authenticated;

-- ---- number the documents that already exist, in date order ---------------
-- Historical invoices get numbers in the order they were issued, so the series
-- reads like a ledger rather than like a migration.
DO $$
DECLARE r record; v_no text;
BEGIN
  FOR r IN
    SELECT id, org_id, kind, EXTRACT(YEAR FROM COALESCE(doc_date, created_at::date))::int AS y
    FROM public.ns_invoice_docs
    WHERE doc_no IS NULL
    ORDER BY org_id, kind, y, COALESCE(doc_date, created_at::date), created_at, id
  LOOP
    v_no := public.ns_invoice_next_no(r.org_id, r.kind, r.y);
    UPDATE public.ns_invoice_docs SET doc_no = v_no WHERE id = r.id;
  END LOOP;
END $$;
