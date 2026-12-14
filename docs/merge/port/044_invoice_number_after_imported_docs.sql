-- The invoice number series started at 1, whatever the company already had.
--
-- A company whose documents were imported (the demo companies, any migration off
-- the old app) already carries numbers the series table has never seen. The first
-- new document then took number 1 and collided with an existing one: the first
-- return in this company failed with
--   duplicate key value ... (org_id, doc_no)=(org_f657562482c84a68, RET-2026-000001)
-- and could never be retried, because the series only advances on success.
--
-- The series now starts after the highest number that already exists for that
-- company, kind and year, and still advances on conflict.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_invoice_next_no(p_org text, p_kind text, p_year integer)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $function$
DECLARE
  v_no     integer;
  v_prefix text;
  v_used   integer;
BEGIN
  IF p_org IS NULL THEN
    RAISE EXCEPTION 'a company id is required' USING ERRCODE = '22023';
  END IF;
  IF current_setting('request.jwt.claims', true) IS NOT NULL
     AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of this company' USING ERRCODE = '42501';
  END IF;

  v_prefix := CASE p_kind
    WHEN 'sale' THEN 'INV-' WHEN 'purchase' THEN 'PUR-' WHEN 'return' THEN 'RET-' ELSE 'DOC-' END
    || p_year::text || '-';

  -- what the company already holds, so a new number can never land on it
  SELECT COALESCE(max(NULLIF(regexp_replace(doc_no, '^.*-', ''), '')::integer), 0)
    INTO v_used
    FROM public.ns_invoice_docs
   WHERE org_id = p_org AND doc_no LIKE v_prefix || '%';

  INSERT INTO public.ns_invoice_series (org_id, kind, year, last)
  VALUES (p_org, p_kind, p_year, GREATEST(v_used + 1, 1))
  ON CONFLICT (org_id, kind, year) DO UPDATE
    SET last = GREATEST(public.ns_invoice_series.last + 1, v_used + 1)
  RETURNING last INTO v_no;

  RETURN v_prefix || lpad(v_no::text, 6, '0');
END; $function$;

COMMIT;
