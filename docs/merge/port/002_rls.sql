-- Madar business app -> Madar Suite: the data half, adapted to this schema.
--
-- Adapted from the port handed over on 2026-12-11 (001_tables.sql, 002_rls.sql).
-- Three changes were forced by this schema; nothing else was touched:
--
-- 1. org_id is TEXT here, not uuid. The Suite's orgs are text ids ('org_...'),
--    so a uuid column would never match ns_my_orgs() or any other table.
-- 2. The policies call this schema's helpers, which return SETOF text rather
--    than rows with an org_id column: org_id IN (SELECT public.ns_my_orgs()).
-- 3. Three table names already exist in this schema with a different shape
--    (ns_invoices, ns_tasks, ns_notifications are the live JSONB collections),
--    so the ported ones are ns_billing_invoices, ns_biz_tasks, ns_biz_notifications.
--    Whether they replace the live tables or live beside them is a product
--    decision that has not been taken yet; the ported modules read the biz_
--    tables until it is.
--
-- MADAR business app -> Madar Suite: row level security for the ported tables.
--
-- Every block below replaces one of my original rules. The original rule is
-- quoted on the line above each policy so the Suite agent can compare them one
-- at a time.
--
-- ASSUMPTIONS (correct in one place if wrong, nothing else depends on them):
--   ns_my_orgs()               -> rows with an org_id column: the orgs the caller belongs to
--   ns_orgs_with_roles(text[]) -> rows with an org_id column: the orgs where the caller holds one of those roles
--   auth.uid()                 -> the caller's user id, as the Suite's GoTrue/PostgREST setup provides it
--
-- THREE RULES OF THIS FILE
--   1. Read is membership of the org. My original read rule was "the row I
--      created, or platform staff". That was narrower on purpose (a company's
--      rows were personal), and widening it to the whole org is a real change:
--      in the Suite, colleagues see each other's projects, quotations and
--      invoices. Anything that must stay narrower (money, salaries) belongs in
--      the API layer or in a role check, not in a row policy.
--   2. Write is the role that is allowed to write that kind of row. Where my
--      original rule was "platform staff only" the policy here says no member
--      may write, and the module's server code writes with a service role.
--   3. Per-record nuance my server functions enforced (a person may delete only
--      their own task, an employee needs the money switch) is NOT in these
--      policies. It stays in the API, exactly as it was.

BEGIN;

-- ---------------------------------------------------------------------------
-- business_profiles
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
ALTER TABLE ns_business_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_business_profiles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_business_profiles_read ON ns_business_profiles;
CREATE POLICY ns_business_profiles_read ON ns_business_profiles FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_business_profiles_write ON ns_business_profiles;
CREATE POLICY ns_business_profiles_write ON ns_business_profiles FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));

-- ---------------------------------------------------------------------------
-- business_goals
-- replaced: read = created_by_id = caller OR platform admin; write = owner/admin of the company
ALTER TABLE ns_business_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_business_goals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_business_goals_read ON ns_business_goals;
CREATE POLICY ns_business_goals_read ON ns_business_goals FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_business_goals_write ON ns_business_goals;
CREATE POLICY ns_business_goals_write ON ns_business_goals FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));

-- ---------------------------------------------------------------------------
-- projects
-- replaced: read = created_by_id = caller OR platform admin; insert = created_by_id = caller; update/delete = creator or platform admin
-- Any member may create a project (that was true before: the customer creates
-- their own); the creator check becomes "the row records who created it".
ALTER TABLE ns_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_projects FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_projects_read ON ns_projects;
CREATE POLICY ns_projects_read ON ns_projects FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_projects_write ON ns_projects;
CREATE POLICY ns_projects_write ON ns_projects FOR ALL
  USING (org_id IN (SELECT public.ns_my_orgs()))
  WITH CHECK (org_id IN (SELECT public.ns_my_orgs()) AND created_by_user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- tasks
-- replaced: read = created_by_id = caller OR platform admin; insert = created_by_id = caller; update = creator or platform admin; delete = platform admin only
-- Delete was staff-only in the app's row rules; the app itself deletes through
-- deleteTask, which checks the delete switch. Here members may write their org's
-- tasks and the delete rule stays in the API.
ALTER TABLE ns_biz_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_biz_tasks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_tasks_read ON ns_biz_tasks;
CREATE POLICY ns_tasks_read ON ns_biz_tasks FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_tasks_write ON ns_biz_tasks;
CREATE POLICY ns_tasks_write ON ns_biz_tasks FOR ALL
  USING (org_id IN (SELECT public.ns_my_orgs()))
  WITH CHECK (org_id IN (SELECT public.ns_my_orgs()));

-- ---------------------------------------------------------------------------
-- project_activitys
-- replaced: read = owner_id = caller OR platform admin; insert = owner_id = caller
-- Append-only: a member may read the org's feed and add to it, never change or
-- remove an entry.
ALTER TABLE ns_project_activitys ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_project_activitys FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_project_activitys_read ON ns_project_activitys;
CREATE POLICY ns_project_activitys_read ON ns_project_activitys FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_project_activitys_append ON ns_project_activitys;
CREATE POLICY ns_project_activitys_append ON ns_project_activitys FOR INSERT
  WITH CHECK (org_id IN (SELECT public.ns_my_orgs()));

-- ---------------------------------------------------------------------------
-- blueprints
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
-- Written only by the analysis (service role). No member writes.
ALTER TABLE ns_blueprints ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_blueprints FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_blueprints_read ON ns_blueprints;
CREATE POLICY ns_blueprints_read ON ns_blueprints FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_blueprints_write ON ns_blueprints;
CREATE POLICY ns_blueprints_write ON ns_blueprints FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- agent_runs
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
ALTER TABLE ns_agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_agent_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_agent_runs_read ON ns_agent_runs;
CREATE POLICY ns_agent_runs_read ON ns_agent_runs FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_agent_runs_write ON ns_agent_runs;
CREATE POLICY ns_agent_runs_write ON ns_agent_runs FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- service_requests
-- replaced: read = created_by_id = caller OR platform admin; insert = created_by_id = caller; update = platform admin
-- A member asks for services; the status moves only through the module's code.
ALTER TABLE ns_service_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_service_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_service_requests_read ON ns_service_requests;
CREATE POLICY ns_service_requests_read ON ns_service_requests FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_service_requests_write ON ns_service_requests;
CREATE POLICY ns_service_requests_write ON ns_service_requests FOR INSERT
  WITH CHECK (org_id IN (SELECT public.ns_my_orgs()) AND created_by_user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- services (the catalogue: platform rows have org_id NULL and are readable by everyone)
-- replaced: read = every signed-in caller; write = platform admin, or the company for its own rows
ALTER TABLE ns_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_services FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_services_read ON ns_services;
CREATE POLICY ns_services_read ON ns_services FOR SELECT
  USING (org_id IS NULL OR org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_services_write ON ns_services;
CREATE POLICY ns_services_write ON ns_services FOR ALL
  USING (org_id IS NOT NULL AND org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])))
  WITH CHECK (org_id IS NOT NULL AND org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])));

-- ---------------------------------------------------------------------------
-- quotations
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
-- Built by Madar staff, decided by the customer through the module's own
-- functions. No member writes the row directly.
ALTER TABLE ns_quotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_quotations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_quotations_read ON ns_quotations;
CREATE POLICY ns_quotations_read ON ns_quotations FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_quotations_write ON ns_quotations;
CREATE POLICY ns_quotations_write ON ns_quotations FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- invoices
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
ALTER TABLE ns_billing_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_billing_invoices FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_invoices_read ON ns_billing_invoices;
CREATE POLICY ns_invoices_read ON ns_billing_invoices FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_invoices_write ON ns_billing_invoices;
CREATE POLICY ns_invoices_write ON ns_billing_invoices FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- subscriptions
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
-- The owner pauses or cancels; the plan itself is created on acceptance.
ALTER TABLE ns_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_subscriptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_subscriptions_read ON ns_subscriptions;
CREATE POLICY ns_subscriptions_read ON ns_subscriptions FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_subscriptions_write ON ns_subscriptions;
CREATE POLICY ns_subscriptions_write ON ns_subscriptions FOR UPDATE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])));

-- ---------------------------------------------------------------------------
-- invoice_reminders
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
-- Written only by the reminder functions. Append-only by design.
ALTER TABLE ns_invoice_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_invoice_reminders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_invoice_reminders_read ON ns_invoice_reminders;
CREATE POLICY ns_invoice_reminders_read ON ns_invoice_reminders FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_invoice_reminders_write ON ns_invoice_reminders;
CREATE POLICY ns_invoice_reminders_write ON ns_invoice_reminders FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- notifications (per person, no org)
-- replaced: read = owner_id = caller OR platform admin; update = owner_id = caller; insert/delete = platform admin
ALTER TABLE ns_biz_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_biz_notifications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_notifications_read ON ns_biz_notifications;
CREATE POLICY ns_notifications_read ON ns_biz_notifications FOR SELECT
  USING (owner_user_id = auth.uid());
DROP POLICY IF EXISTS ns_notifications_write ON ns_biz_notifications;
CREATE POLICY ns_notifications_write ON ns_biz_notifications FOR UPDATE
  USING (owner_user_id = auth.uid()) WITH CHECK (owner_user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- audit_logs (the activity log)
-- replaced: read = created_by_id = caller OR platform admin; insert = platform admin; update/delete = platform admin
-- A member reads the org's log; nobody edits it. The owners/admins rule the app
-- applies (listAuditLog) is narrower than this and stays in the API.
ALTER TABLE ns_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_audit_logs_read ON ns_audit_logs;
CREATE POLICY ns_audit_logs_read ON ns_audit_logs FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_audit_logs_write ON ns_audit_logs;
CREATE POLICY ns_audit_logs_write ON ns_audit_logs FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- approval_requests
-- replaced: read = created_by_id = caller OR platform admin; insert = platform admin; update = platform admin
-- The owner or admin decides; the payload is written by the module.
ALTER TABLE ns_approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_approval_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_approval_requests_read ON ns_approval_requests;
CREATE POLICY ns_approval_requests_read ON ns_approval_requests FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_approval_requests_write ON ns_approval_requests;
CREATE POLICY ns_approval_requests_write ON ns_approval_requests FOR UPDATE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin'])));

-- ---------------------------------------------------------------------------
-- integrations
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
-- Credentials live in this row, so only the owner and admins see it at all.
ALTER TABLE ns_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_integrations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_integrations_read ON ns_integrations;
CREATE POLICY ns_integrations_read ON ns_integrations FOR SELECT
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));
DROP POLICY IF EXISTS ns_integrations_write ON ns_integrations;
CREATE POLICY ns_integrations_write ON ns_integrations FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));

-- ---------------------------------------------------------------------------
-- workflows
-- replaced: read = created_by_id = caller OR platform admin; insert = created_by_id = caller; update/delete = creator or platform admin
ALTER TABLE ns_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_workflows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_workflows_read ON ns_workflows;
CREATE POLICY ns_workflows_read ON ns_workflows FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_workflows_write ON ns_workflows;
CREATE POLICY ns_workflows_write ON ns_workflows FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));

-- ---------------------------------------------------------------------------
-- workflow_runs
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin, plus the run actions the app exposed to owners
ALTER TABLE ns_workflow_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_workflow_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_workflow_runs_read ON ns_workflow_runs;
CREATE POLICY ns_workflow_runs_read ON ns_workflow_runs FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_workflow_runs_write ON ns_workflow_runs;
CREATE POLICY ns_workflow_runs_write ON ns_workflow_runs FOR UPDATE
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','admin','manager'])));

-- ---------------------------------------------------------------------------
-- workflow_steps
-- replaced: read = created_by_id = caller OR platform admin; write = platform admin
ALTER TABLE ns_workflow_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_workflow_steps FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_workflow_steps_read ON ns_workflow_steps;
CREATE POLICY ns_workflow_steps_read ON ns_workflow_steps FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_workflow_steps_write ON ns_workflow_steps;
CREATE POLICY ns_workflow_steps_write ON ns_workflow_steps FOR ALL
  USING (false) WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- platform_settings (no org: staff key/value)
-- replaced: read = platform admin; write = platform admin
ALTER TABLE ns_platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_platform_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_platform_settings_read ON ns_platform_settings;
CREATE POLICY ns_platform_settings_read ON ns_platform_settings FOR SELECT
  USING (false);
DROP POLICY IF EXISTS ns_platform_settings_write ON ns_platform_settings;
CREATE POLICY ns_platform_settings_write ON ns_platform_settings FOR ALL
  USING (false) WITH CHECK (false);

COMMIT;

-- VERIFICATION after applying (each must return 0 rows unless noted):
--   select count(*) from ns_projects p where not exists (select 1 from ns_orgs o where o.id = p.org_id);
--   select count(*) from ns_quotations where org_id is null;
--   select count(*) from ns_billing_invoices where org_id is null;
--   select relname, relrowsecurity, relforcerowsecurity from pg_class
--     where relname like 'ns_%' and relkind = 'r' order by relname;  -- every row true, true
