-- 071: a legacy record cannot exist without a company.
--
-- The app stopped writing these tables when the typed ones arrived, but they still hold
-- the old records — the audit log was backfilled out of them — and every one of them has
-- a nullable org_id. A row with no company is invisible to every policy that scopes by
-- company, so it is not a row a customer can see or fix; it is a row nobody owns.
--
-- Counted before writing this, on the local database: 0 rows with a null org_id across
-- all twenty-five tables. That count is not proof for anyone else's install, which is
-- why this migration refuses rather than repairs: if a table does hold a null row the
-- first block raises with the table's name and the count and changes nothing. Deciding
-- what such a row belongs to is a data question for the person who owns the data, not
-- something a migration guesses.
DO $$
DECLARE
  t text;
  n bigint;
  tables text[] := ARRAY[
    'ns_accounts','ns_activity','ns_advances','ns_attendance','ns_backups',
    'ns_biz_notifications','ns_branches','ns_company_settings','ns_employees',
    'ns_invoices','ns_journals','ns_leads','ns_leaves','ns_ledger','ns_notifications',
    'ns_ops','ns_partners','ns_payroll_runs','ns_products','ns_purchase_orders',
    'ns_services','ns_shifts','ns_stock_moves','ns_tasks','ns_work_orders'];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('select count(*) from public.%I where org_id is null', t) INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION '071: % holds % row(s) with no company — resolve them before this migration; nothing was changed', t, n;
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'ns_accounts','ns_activity','ns_advances','ns_attendance','ns_backups',
    'ns_biz_notifications','ns_branches','ns_company_settings','ns_employees',
    'ns_invoices','ns_journals','ns_leads','ns_leaves','ns_ledger','ns_notifications',
    'ns_ops','ns_partners','ns_payroll_runs','ns_products','ns_purchase_orders',
    'ns_services','ns_shifts','ns_stock_moves','ns_tasks','ns_work_orders'];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    EXECUTE format('alter table public.%I alter column org_id set not null', t);
  END LOOP;
END $$;
