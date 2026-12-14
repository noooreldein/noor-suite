-- Functions that take a company id must check the caller belongs to it.
--
-- The table policies already refuse a foreign company (checked across all 73
-- tables), but a SECURITY DEFINER function runs as its owner and bypasses them.
-- Six trigger helpers were executable by any signed-in user through PostgREST's
-- /rpc door with an arbitrary p_org, and ns_invoice_next_no could be called with
-- another company's id to burn its invoice numbers.

-- 1. The sync helpers only ever run as trigger bodies: a trigger executes its
--    function as the table owner whatever the caller's grants, so removing the
--    EXECUTE grant costs nothing and closes the door.
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public'
             AND p.proname IN ('ns_hr_sync','ns_led_sync','ns_op_sync','ns_misc_sync',
                               'ns_crm_sync','ns_hr_payroll_sync') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
  END LOOP;
END $$;

-- 2. The invoice number allocator is called by a trigger and by the app: it keeps
--    its grant, so it checks the company itself.
CREATE OR REPLACE FUNCTION public.ns_invoice_next_no(p_org text, p_kind text, p_year integer)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_no text;
BEGIN
  IF p_org IS NULL THEN
    RAISE EXCEPTION 'a company id is required' USING ERRCODE = '22023';
  END IF;
  -- "No claims" is not a safe bypass: an anonymous API request has no claims
  -- either. The distinction is whether this is an API request at all — PostgREST
  -- always sets request.jwt.claims, anon included, while a psql migration or the
  -- demo generator connects with no claims set and already holds the password.
  IF current_setting('request.jwt.claims', true) IS NOT NULL
     AND p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RAISE EXCEPTION 'not a member of this company' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.ns_invoice_series (org_id, kind, year, last)
  VALUES (p_org, p_kind, p_year, 1)
  ON CONFLICT (org_id, kind, year) DO UPDATE SET last = public.ns_invoice_series.last + 1
  RETURNING last INTO v_no;
  RETURN CASE p_kind
    WHEN 'sale' THEN 'INV-' WHEN 'purchase' THEN 'PUR-' WHEN 'return' THEN 'RET-' ELSE 'DOC-' END
    || p_year::text || '-' || lpad(v_no, 6, '0');
END; $$;
REVOKE ALL ON FUNCTION public.ns_invoice_next_no(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_invoice_next_no(text, text, integer) TO authenticated;
