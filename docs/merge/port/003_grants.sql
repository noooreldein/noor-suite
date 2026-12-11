-- Grants for the ported tables. The policies decide which rows a caller sees;
-- these grants decide whether the role may touch the table at all. Without them
-- every query comes back 42501 even though the policy would allow it.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ns_business_profiles','ns_business_goals','ns_projects','ns_biz_tasks',
    'ns_project_activitys','ns_blueprints','ns_agent_runs','ns_service_requests',
    'ns_services','ns_quotations','ns_billing_invoices','ns_subscriptions',
    'ns_invoice_reminders','ns_biz_notifications','ns_audit_logs',
    'ns_approval_requests','ns_integrations','ns_workflows','ns_workflow_runs',
    'ns_workflow_steps','ns_platform_settings'
  ] LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
  END LOOP;
END $$;
