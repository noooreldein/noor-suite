-- The dashboard's profit was not the books' profit.
--
-- The card said «صافي الربح» and printed sales invoices minus purchase invoices.
-- The accounting page said «صافي الربح» for the same company and printed revenue
-- minus expenses from the ledger, salaries included. On the seeded company those
-- were 59,810 and −32,070: two screens, one word, and the one an owner glances at
-- was the optimistic one.
--
-- A profit is a statement about the books, so it is computed where the books are.
-- This adds the ledger's figure to the same call the dashboard already makes, from
-- the same accounts and lines the accounting page reads (incomeStatementFromMv in
-- src/lib/accounting.ts is the client-side twin of this sum). The invoice totals
-- stay in the payload, unchanged, because a sales figure is a real thing to show —
-- it just is not profit.
CREATE OR REPLACE FUNCTION public.ns_dashboard_figures(p_months integer DEFAULT 6) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH inv AS (
    SELECT i.org_id AS org_id,
           i.id AS id,
           i.kind AS kind,
           i.status AS status,
           i.partner_id AS partner_id,
           to_char(i.doc_date, 'YYYY-MM-DD') AS d,
           i.total AS total
    FROM public.ns_invoice_docs i
    WHERE i.org_id IN (SELECT public.ns_my_orgs())
  ), monthly AS (
    SELECT to_char(date_trunc('month', d::date), 'YYYY-MM') AS month, SUM(total) AS total
    FROM inv
    WHERE kind = 'sale' AND d ~ '^[0-9]{4}-[0-9]{2}'
      AND d::date >= (date_trunc('month', CURRENT_DATE) - ((p_months - 1) || ' months')::interval)::date
    GROUP BY 1
  ), late AS (
    SELECT inv.id, inv.partner_id, inv.d, inv.total,
           (CURRENT_DATE - inv.d::date) AS days,
           (SELECT p.name FROM public.ns_business_partners p
             WHERE p.org_id = inv.org_id AND p.id = inv.partner_id LIMIT 1) AS partner
    FROM inv
    WHERE kind = 'sale' AND status = 'unpaid' AND d ~ '^[0-9]{4}-[0-9]{2}'
      AND d::date < CURRENT_DATE - 14
    ORDER BY d ASC LIMIT 50
  ), entries AS (
    SELECT e.id FROM public.ns_journal_entries e
    WHERE e.org_id IN (SELECT public.ns_my_orgs())
  ), per_code AS (
    SELECT l.code AS code, SUM(l.debit) AS debit, SUM(l.credit) AS credit
    FROM public.ns_journal_lines l
    WHERE l.entry_id IN (SELECT id FROM entries)
    GROUP BY l.code
  ), books AS (
    SELECT
      COALESCE(SUM(CASE WHEN a.acct_type = 'revenue'
        THEN COALESCE(a.opening, 0) + COALESCE(pc.credit, 0) - COALESCE(pc.debit, 0) END), 0) AS revenue,
      COALESCE(SUM(CASE WHEN a.acct_type = 'expense'
        THEN COALESCE(a.opening, 0) + COALESCE(pc.debit, 0) - COALESCE(pc.credit, 0) END), 0) AS expenses
    FROM public.ns_led_accounts a
    LEFT JOIN per_code pc ON pc.code = a.code
    WHERE a.org_id IN (SELECT public.ns_my_orgs())
      AND a.is_group = false
  )
  SELECT jsonb_build_object(
    'revenue', COALESCE((SELECT SUM(total) FROM inv WHERE kind = 'sale' AND COALESCE(status,'') <> 'cancelled'), 0),
    'spend', COALESCE((SELECT SUM(total) FROM inv WHERE kind = 'purchase' AND COALESCE(status,'') <> 'cancelled'), 0),
    'unpaid_count', (SELECT count(*) FROM inv WHERE status = 'unpaid'),
    'overdue_count', (SELECT count(*) FROM inv WHERE kind = 'sale' AND status = 'unpaid'
                        AND d ~ '^[0-9]{4}-[0-9]{2}' AND d::date < CURRENT_DATE - 14),
    'overdue', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'partner_id', partner_id, 'partner', partner, 'date', d, 'total', total, 'days', days) ORDER BY d) FROM late), '[]'::jsonb),
    'monthly', COALESCE((SELECT jsonb_agg(jsonb_build_object('month', month, 'total', total) ORDER BY month) FROM monthly), '[]'::jsonb),
    -- the two figures the profit is made of, so the card can be rebuilt from them
    'ledger_revenue', (SELECT revenue FROM books),
    'ledger_expenses', (SELECT expenses FROM books),
    'net_profit', (SELECT revenue - expenses FROM books)
  );
$$;

REVOKE ALL ON FUNCTION public.ns_dashboard_figures(integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_dashboard_figures(integer) TO authenticated;
