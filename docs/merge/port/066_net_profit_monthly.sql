-- The reports page showed a margin and no net. A business owner who needs the
-- month's net then quotes the margin as if it were one — the same confusion the
-- dashboard card had, one screen over.
--
-- This is the ledger's net per month, from the same accounts and journal lines the
-- income statement reads. Opening balances are deliberately excluded: they are a
-- position, not a month, and adding them to the first month would invent profit.
CREATE OR REPLACE FUNCTION public.ns_net_profit_monthly(p_months integer DEFAULT 6) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH span AS (
    SELECT (date_trunc('month', CURRENT_DATE) - ((p_months - 1) || ' months')::interval)::date AS first_day
  ), e AS (
    SELECT je.id, je.entry_date
    FROM public.ns_journal_entries je, span
    WHERE je.org_id IN (SELECT public.ns_my_orgs())
      AND je.entry_date >= span.first_day
  ), per_month_type AS (
    SELECT to_char(date_trunc('month', e.entry_date), 'YYYY-MM') AS month,
           a.acct_type AS t,
           SUM(CASE WHEN a.acct_type = 'revenue' THEN l.credit - l.debit
                    WHEN a.acct_type = 'expense' THEN l.debit - l.credit
                    ELSE 0 END) AS amount
    FROM e
    JOIN public.ns_journal_lines l ON l.entry_id = e.id
    JOIN public.ns_led_accounts a
      ON a.code = l.code
     AND a.org_id IN (SELECT public.ns_my_orgs())
     AND a.is_group = false
    GROUP BY 1, 2
  ), months AS (
    SELECT month,
           SUM(CASE WHEN t = 'revenue' THEN amount WHEN t = 'expense' THEN -amount ELSE 0 END) AS net,
           SUM(CASE WHEN t = 'revenue' THEN amount ELSE 0 END) AS revenue,
           SUM(CASE WHEN t = 'expense' THEN amount ELSE 0 END) AS expenses
    FROM per_month_type
    GROUP BY month
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('month', month, 'net', net, 'revenue', revenue, 'expenses', expenses) ORDER BY month), '[]'::jsonb)
  FROM months;
$$;

REVOKE ALL ON FUNCTION public.ns_net_profit_monthly(integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ns_net_profit_monthly(integer) TO authenticated;
