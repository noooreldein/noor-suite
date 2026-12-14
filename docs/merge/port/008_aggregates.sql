-- ---------------------------------------------------------------------------
-- 008 — the totals a window cannot give
--
-- Three screens added up what the browser happened to hold: the customer
-- profile, the POS shift summary, and (fixed separately) the general journal.
-- On a company with years of history the first two were quietly wrong, and the
-- shift summary wrote its wrong number into the shift record permanently.
-- ---------------------------------------------------------------------------

-- the customer's own totals, over every document they have
CREATE OR REPLACE FUNCTION public.ns_partner_totals(p_partner_id text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH d AS (
    SELECT * FROM public.ns_invoice_docs
    WHERE partner_id = p_partner_id
      AND org_id IN (SELECT public.ns_my_orgs())
      AND COALESCE(status, '') <> 'cancelled'
  )
  SELECT jsonb_build_object(
    'sales_total', COALESCE((SELECT SUM(total) FROM d WHERE kind = 'sale'), 0),
    'sales_count', (SELECT count(*) FROM d WHERE kind = 'sale'),
    'purchases_total', COALESCE((SELECT SUM(total) FROM d WHERE kind = 'purchase'), 0),
    'purchases_count', (SELECT count(*) FROM d WHERE kind = 'purchase'),
    'outstanding', COALESCE((SELECT SUM(total - collected) FROM d
                              WHERE kind = 'sale' AND total - collected > 0), 0),
    'unpaid_count', (SELECT count(*) FROM d WHERE kind = 'sale' AND status = 'unpaid'),
    'last_sale', (SELECT max(doc_date) FROM d WHERE kind = 'sale')
  );
$$;
REVOKE ALL ON FUNCTION public.ns_partner_totals(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_partner_totals(text) TO authenticated;

-- what a POS shift actually sold, counted by the database
CREATE OR REPLACE FUNCTION public.ns_shift_totals(p_shift_id text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH d AS (
    SELECT * FROM public.ns_invoice_docs
    WHERE shift_id = p_shift_id AND org_id IN (SELECT public.ns_my_orgs())
      AND COALESCE(status, '') <> 'cancelled'
  )
  SELECT jsonb_build_object(
    'count', (SELECT count(*) FROM d),
    'total', COALESCE((SELECT SUM(total) FROM d), 0),
    'cash', COALESCE((SELECT SUM(collected) FROM d WHERE COALESCE(payment_method, 'cash') = 'cash'), 0)
  );
$$;
REVOKE ALL ON FUNCTION public.ns_shift_totals(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_shift_totals(text) TO authenticated;

-- One page of the general journal, newest first, with the total. The list used
-- to be the newest 400 the browser held; ordering by the JSONB date through
-- PostgREST is not reliable, so the database orders and pages it here.
CREATE OR REPLACE FUNCTION public.ns_journal_page(p_offset integer DEFAULT 0, p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH j AS (
    SELECT j.id, j.org_id, j.data, j.created_at
    FROM public.ns_journals j
    WHERE j.org_id IN (SELECT public.ns_my_orgs())
    ORDER BY (j.data->>'date') DESC NULLS LAST, j.created_at DESC
    LIMIT greatest(p_limit, 1) OFFSET greatest(p_offset, 0)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.ns_journals WHERE org_id IN (SELECT public.ns_my_orgs())),
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', j.id, 'data', j.data, 'org_id', j.org_id)) FROM j), '[]'::jsonb)
  );
$$;
REVOKE ALL ON FUNCTION public.ns_journal_page(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_journal_page(integer, integer) TO authenticated;
