-- Pay is not a cashier's business.
--
-- Every ported table granted read to anyone in the company (org_id IN ns_my_orgs()),
-- which is right for products, invoices and branches and wrong for salaries, payroll
-- runs and the chart of accounts. The audit found a cashier, a warehouse user and a
-- sales rep all reading ns_hr_payroll_runs and ns_hr_employees.
--
-- Read is now limited to the roles whose job needs it. The app already hides these
-- modules from the other roles (src/lib/permissions.ts), so the screen and the
-- database now agree.

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ns_hr_employees','ns_hr_advances','ns_hr_leaves',
                           'ns_hr_payroll_runs','ns_hr_payroll_lines','ns_led_accounts'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format($f$CREATE POLICY %I ON public.%I FOR SELECT
      USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant'])))$f$,
      t || '_read', t);
  END LOOP;
END $$;
