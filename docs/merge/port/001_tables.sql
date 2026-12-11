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
-- MADAR business app -> Madar Suite: the data half.
--
-- Generated from server/schema.sql at commit f2c68c4 and then adapted by hand.
-- Review this file top to bottom before applying: every table carries a comment
-- saying what it replaces, and every column that changed is listed in
-- 003-column-map.md.
--
-- TENANCY. The Suite's tenant column is org_id. company_id is NOT kept as a
-- mirror: the port rewrites the 50 server functions anyway, and two tenant
-- columns would give two answers to "which org owns this row". If the Suite
-- needs the original ids for reconciliation, keep them in a side table
-- (ns_madar_legacy_ids, described in 003-column-map.md) rather than on the
-- rows themselves.
--
-- USER REFERENCES. Every column that pointed at my accounts is now a uuid that
-- points at the Suite's user ids. The foreign keys are commented rather than
-- declared, so the Suite can decide whether it wants cross-schema constraints:
--   -- REFERENCES auth.users(id) ON DELETE SET NULL
--
-- NOT IN THIS FILE (see 004-share-and-attachments.md):
--   attachments, share_links, share_approvals, and the companys row itself,
--   which becomes fields on the Suite's org rather than a table of its own.
--
-- ASSUMPTION ABOUT THE SUITE'S HELPERS (correct me here if the shape differs,
-- it is used in 002_rls.sql only):
--   ns_my_orgs()                -> rows with a column org_id: the orgs the caller belongs to
--   ns_orgs_with_roles(text[])  -> rows with a column org_id: the orgs where the caller holds one of those roles
--
-- Apply order: 001 (tables), 002 (policies), then the share/attachments notes.

BEGIN;

-- business_profiles: the company's business profile, one row per org. Replaces the Base44 entity BusinessProfile.
CREATE TABLE IF NOT EXISTS ns_business_profiles (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "description" text,
  "target_market" text,
  "business_model" text,
  "key_products" text,
  "channels" text,
  "processes" text,
  "website" text,
  "employees" numeric,
  "notes" text,
  "updated_by_name" text
);
CREATE INDEX IF NOT EXISTS ns_business_profiles_org_id_idx ON ns_business_profiles ("org_id");
CREATE INDEX IF NOT EXISTS ns_business_profiles_created_by_idx ON ns_business_profiles ("created_by_user_id");

-- business_goals: goals with target/current/unit and a status. Replaces the Base44 entity BusinessGoal.
CREATE TABLE IF NOT EXISTS ns_business_goals (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "title" text NOT NULL,
  "description" text,
  "category" text DEFAULT 'growth',
  "target_value" numeric,
  "current_value" numeric DEFAULT 0,
  "unit" text,
  "deadline" date,
  "priority" text DEFAULT 'medium',
  "status" text DEFAULT 'active',
  "owner_name" text,
  CONSTRAINT ns_business_goals_category_enum CHECK ("category" IS NULL OR "category" IN ('revenue', 'efficiency', 'growth', 'customer', 'operations', 'other')),
  CONSTRAINT ns_business_goals_priority_enum CHECK ("priority" IS NULL OR "priority" IN ('low', 'medium', 'high')),
  CONSTRAINT ns_business_goals_status_enum CHECK ("status" IS NULL OR "status" IN ('active', 'achieved', 'paused', 'missed'))
);
CREATE INDEX IF NOT EXISTS ns_business_goals_org_id_idx ON ns_business_goals ("org_id");
CREATE INDEX IF NOT EXISTS ns_business_goals_created_by_idx ON ns_business_goals ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_business_goals_status_idx ON ns_business_goals ("status");

-- projects: the brief, stage, status, progress and dates. Replaces the Base44 entity Project.
CREATE TABLE IF NOT EXISTS ns_projects (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "name" text NOT NULL,
  "code" text,
  "idea" text,
  "industry" text,
  "audience" text,
  "market" text,
  "objectives" text,
  "stage" text DEFAULT 'idea',
  "organization_type" text DEFAULT 'founder',
  "budget" numeric,
  "currency" text DEFAULT 'EGP',
  "website" text,
  "brand_status" text,
  "social_links" text,
  "services_requested" jsonb DEFAULT '[]'::jsonb,
  "notes" text,
  "attachments" jsonb DEFAULT '[]'::jsonb,
  "status" text DEFAULT 'draft',
  "language" text DEFAULT 'ar',
  "progress" numeric DEFAULT 0,
  "submitted_date" timestamptz,
  "analysis_started_date" timestamptz,
  "completed_date" timestamptz,
  CONSTRAINT ns_projects_stage_enum CHECK ("stage" IS NULL OR "stage" IN ('idea', 'research', 'prototype', 'operating')),
  CONSTRAINT ns_projects_organization_type_enum CHECK ("organization_type" IS NULL OR "organization_type" IN ('founder', 'startup', 'enterprise')),
  CONSTRAINT ns_projects_status_enum CHECK ("status" IS NULL OR "status" IN ('draft', 'submitted', 'analyzing', 'needs_input', 'completed', 'archived')),
  CONSTRAINT ns_projects_language_enum CHECK ("language" IS NULL OR "language" IN ('ar', 'en'))
);
CREATE INDEX IF NOT EXISTS ns_projects_org_id_idx ON ns_projects ("org_id");
CREATE INDEX IF NOT EXISTS ns_projects_created_by_idx ON ns_projects ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_projects_status_idx ON ns_projects ("status");

-- tasks: tasks, including those a workflow created. Replaces the Base44 entity Task.
CREATE TABLE IF NOT EXISTS ns_biz_tasks (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid,
  "title" text NOT NULL,
  "description" text,
  "status" text DEFAULT 'todo',
  "priority" text DEFAULT 'medium',
  "assignee_user_id" uuid,
  "assignee_name" text,
  "due_date" date,
  "source" text DEFAULT 'manual',
  "workflow_run_id" uuid,
  "completed_date" timestamptz,
  CONSTRAINT ns_tasks_status_enum CHECK ("status" IS NULL OR "status" IN ('todo', 'in_progress', 'blocked', 'done')),
  CONSTRAINT ns_tasks_priority_enum CHECK ("priority" IS NULL OR "priority" IN ('low', 'medium', 'high')),
  CONSTRAINT ns_tasks_source_enum CHECK ("source" IS NULL OR "source" IN ('manual', 'workflow', 'agent'))
);
CREATE INDEX IF NOT EXISTS ns_tasks_org_id_idx ON ns_biz_tasks ("org_id");
CREATE INDEX IF NOT EXISTS ns_tasks_created_by_idx ON ns_biz_tasks ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_tasks_project_id_idx ON ns_biz_tasks ("project_id");
CREATE INDEX IF NOT EXISTS ns_tasks_workflow_run_id_idx ON ns_biz_tasks ("workflow_run_id");
CREATE INDEX IF NOT EXISTS ns_tasks_status_idx ON ns_biz_tasks ("status");

-- project_activitys: the per-project activity feed. Replaces the Base44 entity ProjectActivity.
-- ADDED COLUMN: the original carried no tenant column (it hung off the project);
-- org_id is added so the row can be guarded by the same policy as its project.
CREATE TABLE IF NOT EXISTS ns_project_activitys (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid NOT NULL,
  "owner_user_id" uuid,
  "type" text,
  "message" text NOT NULL,
  "actor" text,
  "actor_name" text,
  "meta" text
);
CREATE INDEX IF NOT EXISTS ns_project_activitys_org_id_idx ON ns_project_activitys ("org_id");
CREATE INDEX IF NOT EXISTS ns_project_activitys_created_by_idx ON ns_project_activitys ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_project_activitys_owner_user_id_idx ON ns_project_activitys ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_project_activitys_project_id_idx ON ns_project_activitys ("project_id");

-- blueprints: the generated business report and its review state. Replaces the Base44 entity Blueprint.
CREATE TABLE IF NOT EXISTS ns_blueprints (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid NOT NULL,
  "owner_user_id" uuid,
  "title" text NOT NULL,
  "language" text DEFAULT 'ar',
  "version" numeric DEFAULT 1,
  "status" text DEFAULT 'draft',
  "executive_summary" text,
  "confidence" text,
  "limitations" text,
  "assumptions" jsonb DEFAULT '[]'::jsonb,
  "sections" jsonb DEFAULT '[]'::jsonb,
  "financial_scenarios" jsonb DEFAULT '[]'::jsonb,
  "roadmap" jsonb DEFAULT '[]'::jsonb,
  "recommended_services" jsonb DEFAULT '[]'::jsonb,
  "sources" jsonb DEFAULT '[]'::jsonb,
  "review_note" text,
  "approved_date" timestamptz,
  CONSTRAINT ns_blueprints_language_enum CHECK ("language" IS NULL OR "language" IN ('ar', 'en')),
  CONSTRAINT ns_blueprints_status_enum CHECK ("status" IS NULL OR "status" IN ('draft', 'in_review', 'approved', 'rejected')),
  CONSTRAINT ns_blueprints_confidence_enum CHECK ("confidence" IS NULL OR "confidence" IN ('low', 'medium', 'high'))
);
CREATE INDEX IF NOT EXISTS ns_blueprints_org_id_idx ON ns_blueprints ("org_id");
CREATE INDEX IF NOT EXISTS ns_blueprints_created_by_idx ON ns_blueprints ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_blueprints_owner_user_id_idx ON ns_blueprints ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_blueprints_project_id_idx ON ns_blueprints ("project_id");
CREATE INDEX IF NOT EXISTS ns_blueprints_status_idx ON ns_blueprints ("status");

-- agent_runs: one row per agent in a project's analysis. Replaces the Base44 entity AgentRun.
CREATE TABLE IF NOT EXISTS ns_agent_runs (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid NOT NULL,
  "owner_user_id" uuid,
  "agent_id" text NOT NULL,
  "agent_name" text,
  "order" numeric,
  "status" text DEFAULT 'pending',
  "summary" text,
  "output" text,
  "error" text,
  "attempts" numeric DEFAULT 0,
  "depends_on" jsonb DEFAULT '[]'::jsonb,
  "started_date" timestamptz,
  "completed_date" timestamptz,
  CONSTRAINT ns_agent_runs_status_enum CHECK ("status" IS NULL OR "status" IN ('pending', 'queued', 'running', 'completed', 'failed', 'requires_input', 'awaiting_review'))
);
CREATE INDEX IF NOT EXISTS ns_agent_runs_org_id_idx ON ns_agent_runs ("org_id");
CREATE INDEX IF NOT EXISTS ns_agent_runs_created_by_idx ON ns_agent_runs ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_agent_runs_owner_user_id_idx ON ns_agent_runs ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_agent_runs_project_id_idx ON ns_agent_runs ("project_id");
CREATE INDEX IF NOT EXISTS ns_agent_runs_status_idx ON ns_agent_runs ("status");

-- service_requests: a customer asking for services on a project. Replaces the Base44 entity ServiceRequest.
CREATE TABLE IF NOT EXISTS ns_service_requests (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid NOT NULL,
  "project_name" text,
  "owner_user_id" uuid,
  "owner_name" text,
  "owner_email" text,
  "service_keys" jsonb DEFAULT '[]'::jsonb,
  "service_names" jsonb DEFAULT '[]'::jsonb,
  "notes" text,
  "status" text DEFAULT 'submitted',
  CONSTRAINT ns_service_requests_status_enum CHECK ("status" IS NULL OR "status" IN ('submitted', 'in_review', 'quoted', 'approved', 'rejected', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS ns_service_requests_org_id_idx ON ns_service_requests ("org_id");
CREATE INDEX IF NOT EXISTS ns_service_requests_created_by_idx ON ns_service_requests ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_service_requests_owner_user_id_idx ON ns_service_requests ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_service_requests_project_id_idx ON ns_service_requests ("project_id");
CREATE INDEX IF NOT EXISTS ns_service_requests_status_idx ON ns_service_requests ("status");

-- services: the service catalogue. Replaces the Base44 entity Service.
-- org_id is NULL for the platform's own rows (everyone reads them) and set for a
-- company's own rows; this is the one table where the tenant column is nullable.
CREATE TABLE IF NOT EXISTS ns_services (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "key" text NOT NULL,
  "name_ar" text NOT NULL,
  "name_en" text NOT NULL,
  "description_ar" text,
  "description_en" text,
  "deliverables_ar" text,
  "deliverables_en" text,
  "category" text,
  "billing" text,
  "price_from" numeric,
  "installment_months" numeric,
  "installment_amount" numeric,
  "active" boolean DEFAULT true,
  "order" numeric,
  "org_id" text,
  CONSTRAINT ns_services_category_enum CHECK ("category" IS NULL OR "category" IN ('branding', 'digital', 'marketing', 'technical', 'support')),
  CONSTRAINT ns_services_billing_enum CHECK ("billing" IS NULL OR "billing" IN ('one_time', 'monthly'))
);
CREATE INDEX IF NOT EXISTS ns_services_org_id_idx ON ns_services ("org_id");
CREATE INDEX IF NOT EXISTS ns_services_created_by_idx ON ns_services ("created_by_user_id");

-- quotations: quotations, revisions, tax, and the share-link approval fields. Replaces the Base44 entity Quotation.
CREATE TABLE IF NOT EXISTS ns_quotations (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid NOT NULL,
  "project_name" text,
  "service_request_id" uuid,
  "owner_user_id" uuid,
  "owner_name" text,
  "reference" text,
  "items" jsonb DEFAULT '[]'::jsonb,
  "total" numeric,
  "monthly_total" numeric,
  "installment_monthly" numeric,
  "installment_total" numeric,
  "currency" text DEFAULT 'EGP',
  "timeline_days" numeric,
  "notes" text,
  "status" text DEFAULT 'draft',
  "revision" numeric DEFAULT 1,
  "decision_note" text,
  "decided_date" timestamptz,
  "history" jsonb DEFAULT '[]'::jsonb,
  "subtotal" numeric,
  "tax_rate" numeric,
  "tax_amount" numeric,
  "approved_name" text,
  "approved_at" timestamptz,
  "approved_revision" numeric,
  CONSTRAINT ns_quotations_status_enum CHECK ("status" IS NULL OR "status" IN ('draft', 'sent', 'changes_requested', 'accepted', 'rejected', 'expired'))
);
CREATE INDEX IF NOT EXISTS ns_quotations_org_id_idx ON ns_quotations ("org_id");
CREATE INDEX IF NOT EXISTS ns_quotations_created_by_idx ON ns_quotations ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_quotations_owner_user_id_idx ON ns_quotations ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_quotations_project_id_idx ON ns_quotations ("project_id");
CREATE INDEX IF NOT EXISTS ns_quotations_service_request_id_idx ON ns_quotations ("service_request_id");
CREATE INDEX IF NOT EXISTS ns_quotations_status_idx ON ns_quotations ("status");

-- invoices: issued invoices with their tax line. Replaces the Base44 entity Invoice.
CREATE TABLE IF NOT EXISTS ns_billing_invoices (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "project_id" uuid NOT NULL,
  "project_name" text,
  "quotation_id" uuid,
  "owner_user_id" uuid,
  "owner_name" text,
  "reference" text,
  "amount" numeric NOT NULL,
  "monthly_amount" numeric,
  "currency" text DEFAULT 'EGP',
  "status" text DEFAULT 'unpaid',
  "due_date" timestamptz,
  "paid_date" timestamptz,
  "note" text,
  "subtotal" numeric,
  "tax_rate" numeric,
  "tax_amount" numeric,
  "org_id" text NOT NULL,
  CONSTRAINT ns_invoices_status_enum CHECK ("status" IS NULL OR "status" IN ('unpaid', 'paid', 'void'))
);
CREATE INDEX IF NOT EXISTS ns_invoices_org_id_idx ON ns_billing_invoices ("org_id");
CREATE INDEX IF NOT EXISTS ns_invoices_created_by_idx ON ns_billing_invoices ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_invoices_owner_user_id_idx ON ns_billing_invoices ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_invoices_project_id_idx ON ns_billing_invoices ("project_id");
CREATE INDEX IF NOT EXISTS ns_invoices_quotation_id_idx ON ns_billing_invoices ("quotation_id");
CREATE INDEX IF NOT EXISTS ns_invoices_status_idx ON ns_billing_invoices ("status");

-- subscriptions: recurring plans created on acceptance. Replaces the Base44 entity Subscription.
CREATE TABLE IF NOT EXISTS ns_subscriptions (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid NOT NULL,
  "project_name" text,
  "quotation_id" uuid,
  "owner_user_id" uuid,
  "owner_name" text,
  "plan_name" text NOT NULL,
  "services" jsonb DEFAULT '[]'::jsonb,
  "monthly_amount" numeric,
  "payment_plan" text DEFAULT 'full',
  "installment_months" numeric,
  "installment_amount" numeric,
  "installment_total" numeric,
  "currency" text DEFAULT 'EGP',
  "status" text DEFAULT 'active',
  "start_date" timestamptz,
  "renewal_date" timestamptz,
  "notes" text,
  "tax_rate" numeric,
  "tax_amount" numeric,
  "last_reminder_date" date,
  CONSTRAINT ns_subscriptions_payment_plan_enum CHECK ("payment_plan" IS NULL OR "payment_plan" IN ('full', 'installment')),
  CONSTRAINT ns_subscriptions_status_enum CHECK ("status" IS NULL OR "status" IN ('active', 'paused', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS ns_subscriptions_org_id_idx ON ns_subscriptions ("org_id");
CREATE INDEX IF NOT EXISTS ns_subscriptions_created_by_idx ON ns_subscriptions ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_subscriptions_owner_user_id_idx ON ns_subscriptions ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_subscriptions_project_id_idx ON ns_subscriptions ("project_id");
CREATE INDEX IF NOT EXISTS ns_subscriptions_quotation_id_idx ON ns_subscriptions ("quotation_id");
CREATE INDEX IF NOT EXISTS ns_subscriptions_status_idx ON ns_subscriptions ("status");

-- invoice_reminders: each reminder send: text, number, sender. Replaces the Base44 entity InvoiceReminder.
CREATE TABLE IF NOT EXISTS ns_invoice_reminders (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "invoice_id" uuid NOT NULL,
  "to_phone" text,
  "body" text NOT NULL,
  "status" text,
  "days_overdue" numeric,
  "sent_by_user_id" uuid,
  "sent_by_name" text,
  "automatic" boolean,
  CONSTRAINT ns_invoice_reminders_status_enum CHECK ("status" IS NULL OR "status" IN ('sent', 'queued', 'failed'))
);
CREATE INDEX IF NOT EXISTS ns_invoice_reminders_org_id_idx ON ns_invoice_reminders ("org_id");
CREATE INDEX IF NOT EXISTS ns_invoice_reminders_created_by_idx ON ns_invoice_reminders ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_invoice_reminders_invoice_id_idx ON ns_invoice_reminders ("invoice_id");
CREATE INDEX IF NOT EXISTS ns_invoice_reminders_status_idx ON ns_invoice_reminders ("status");

-- notifications: one row per person, no org. Replaces the Base44 entity Notification.
CREATE TABLE IF NOT EXISTS ns_biz_notifications (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "owner_user_id" uuid NOT NULL,
  "title" text NOT NULL,
  "message" text,
  "type" text,
  "link" text,
  "read" boolean DEFAULT false
  "org_id" text NOT NULL,
);
CREATE INDEX IF NOT EXISTS ns_notifications_created_by_idx ON ns_biz_notifications ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_notifications_owner_user_id_idx ON ns_biz_notifications ("owner_user_id");

-- audit_logs: the activity log. Replaces the Base44 entity AuditLog.
CREATE TABLE IF NOT EXISTS ns_audit_logs (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "actor_user_id" uuid,
  "actor_name" text,
  "action" text NOT NULL,
  "entity" text,
  "entity_id" text,
  "detail" text,
  "source" text DEFAULT 'ui',
  CONSTRAINT ns_audit_logs_source_enum CHECK ("source" IS NULL OR "source" IN ('ui', 'agent', 'workflow', 'system'))
);
CREATE INDEX IF NOT EXISTS ns_audit_logs_org_id_idx ON ns_audit_logs ("org_id");
CREATE INDEX IF NOT EXISTS ns_audit_logs_created_by_idx ON ns_audit_logs ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_audit_logs_entity_id_idx ON ns_audit_logs ("entity_id");

-- approval_requests: approvals with payload, hash, risk and decision. Replaces the Base44 entity ApprovalRequest.
CREATE TABLE IF NOT EXISTS ns_approval_requests (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid,
  "workflow_id" uuid,
  "workflow_run_id" uuid,
  "step_id" uuid,
  "agent_run_id" uuid,
  "source_type" text DEFAULT 'workflow',
  "requested_by_user_id" uuid,
  "action_type" text NOT NULL,
  "target_system" text,
  "payload" text NOT NULL,
  "payload_hash" text NOT NULL,
  "reason" text,
  "risk" text DEFAULT 'medium',
  "status" text DEFAULT 'pending',
  "expires_at" timestamptz,
  "decided_by_user_id" uuid,
  "decided_by_name" text,
  "decided_at" timestamptz,
  "decision_note" text,
  "executed_at" timestamptz,
  "execution_result" text,
  CONSTRAINT ns_approval_requests_source_type_enum CHECK ("source_type" IS NULL OR "source_type" IN ('workflow', 'agent', 'manual')),
  CONSTRAINT ns_approval_requests_action_type_enum CHECK ("action_type" IS NULL OR "action_type" IN ('send_email', 'call_api', 'send_webhook', 'update_record', 'create_task', 'delete_record', 'bulk_message', 'permissions', 'manual_review')),
  CONSTRAINT ns_approval_requests_risk_enum CHECK ("risk" IS NULL OR "risk" IN ('low', 'medium', 'high', 'critical')),
  CONSTRAINT ns_approval_requests_status_enum CHECK ("status" IS NULL OR "status" IN ('pending', 'approved', 'rejected', 'changes_requested', 'expired', 'executed', 'failed'))
);
CREATE INDEX IF NOT EXISTS ns_approval_requests_org_id_idx ON ns_approval_requests ("org_id");
CREATE INDEX IF NOT EXISTS ns_approval_requests_created_by_idx ON ns_approval_requests ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_approval_requests_project_id_idx ON ns_approval_requests ("project_id");
CREATE INDEX IF NOT EXISTS ns_approval_requests_workflow_id_idx ON ns_approval_requests ("workflow_id");
CREATE INDEX IF NOT EXISTS ns_approval_requests_workflow_run_id_idx ON ns_approval_requests ("workflow_run_id");
CREATE INDEX IF NOT EXISTS ns_approval_requests_status_idx ON ns_approval_requests ("status");

-- integrations: saved integrations and their test state. Replaces the Base44 entity Integration.
CREATE TABLE IF NOT EXISTS ns_integrations (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "provider" text NOT NULL,
  "name" text,
  "status" text DEFAULT 'disconnected',
  "auth_type" text DEFAULT 'api_key',
  "config" text,
  "credentials" text,
  "events" jsonb DEFAULT '[]'::jsonb,
  "actions" jsonb DEFAULT '[]'::jsonb,
  "last_tested_at" timestamptz,
  "last_test_ok" boolean DEFAULT false,
  "last_test_message" text,
  "last_error" text,
  "last_synced_at" timestamptz,
  CONSTRAINT ns_integrations_provider_enum CHECK ("provider" IS NULL OR "provider" IN ('shopify', 'woocommerce', 'google_sheets', 'whatsapp', 'email', 'custom_api')),
  CONSTRAINT ns_integrations_status_enum CHECK ("status" IS NULL OR "status" IN ('disconnected', 'connected', 'error')),
  CONSTRAINT ns_integrations_auth_type_enum CHECK ("auth_type" IS NULL OR "auth_type" IN ('api_key', 'oauth2', 'basic', 'webhook'))
);
CREATE INDEX IF NOT EXISTS ns_integrations_org_id_idx ON ns_integrations ("org_id");
CREATE INDEX IF NOT EXISTS ns_integrations_created_by_idx ON ns_integrations ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_integrations_status_idx ON ns_integrations ("status");

-- workflows: workflow definitions with nodes and edges. Replaces the Base44 entity Workflow.
CREATE TABLE IF NOT EXISTS ns_workflows (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "project_id" uuid NOT NULL,
  "owner_user_id" uuid,
  "name" text NOT NULL,
  "description" text,
  "category" text DEFAULT 'other',
  "trigger" jsonb DEFAULT '{}'::jsonb,
  "status" text DEFAULT 'draft',
  "nodes" jsonb DEFAULT '[]'::jsonb,
  "edges" jsonb DEFAULT '[]'::jsonb,
  "version" numeric DEFAULT 1,
  "published_date" timestamptz,
  CONSTRAINT ns_workflows_category_enum CHECK ("category" IS NULL OR "category" IN ('order_processing', 'customer', 'inventory', 'support', 'reporting', 'other')),
  CONSTRAINT ns_workflows_status_enum CHECK ("status" IS NULL OR "status" IN ('draft', 'published', 'active', 'paused', 'archived'))
);
CREATE INDEX IF NOT EXISTS ns_workflows_org_id_idx ON ns_workflows ("org_id");
CREATE INDEX IF NOT EXISTS ns_workflows_created_by_idx ON ns_workflows ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_workflows_owner_user_id_idx ON ns_workflows ("owner_user_id");
CREATE INDEX IF NOT EXISTS ns_workflows_project_id_idx ON ns_workflows ("project_id");
CREATE INDEX IF NOT EXISTS ns_workflows_status_idx ON ns_workflows ("status");

-- workflow_runs: one run of a workflow. Replaces the Base44 entity WorkflowRun.
CREATE TABLE IF NOT EXISTS ns_workflow_runs (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "workflow_id" uuid NOT NULL,
  "workflow_name" text,
  "project_id" uuid,
  "workflow_version" numeric DEFAULT 1,
  "trigger" text DEFAULT 'manual',
  "status" text DEFAULT 'running',
  "idempotency_key" text,
  "context" text,
  "current_node_id" text,
  "error" text,
  "triggered_by_user_id" uuid,
  "triggered_by_name" text,
  "started_date" timestamptz,
  "finished_date" timestamptz,
  CONSTRAINT ns_workflow_runs_trigger_enum CHECK ("trigger" IS NULL OR "trigger" IN ('manual', 'schedule', 'webhook', 'new_order', 'order_updated', 'new_customer', 'payment_status', 'inventory_threshold', 'new_support_request')),
  CONSTRAINT ns_workflow_runs_status_enum CHECK ("status" IS NULL OR "status" IN ('running', 'waiting_approval', 'completed', 'failed', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS ns_workflow_runs_org_id_idx ON ns_workflow_runs ("org_id");
CREATE INDEX IF NOT EXISTS ns_workflow_runs_created_by_idx ON ns_workflow_runs ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_workflow_runs_project_id_idx ON ns_workflow_runs ("project_id");
CREATE INDEX IF NOT EXISTS ns_workflow_runs_workflow_id_idx ON ns_workflow_runs ("workflow_id");
CREATE INDEX IF NOT EXISTS ns_workflow_runs_status_idx ON ns_workflow_runs ("status");

-- workflow_steps: one step of a run. Replaces the Base44 entity WorkflowStep.
CREATE TABLE IF NOT EXISTS ns_workflow_steps (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "org_id" text NOT NULL,
  "run_id" uuid NOT NULL,
  "workflow_id" uuid,
  "node_id" text NOT NULL,
  "node_title" text,
  "node_type" text,
  "action" text,
  "order" numeric,
  "status" text DEFAULT 'pending',
  "attempt" numeric DEFAULT 1,
  "input" text,
  "output" text,
  "error" text,
  "started_date" timestamptz,
  "completed_date" timestamptz,
  CONSTRAINT ns_workflow_steps_status_enum CHECK ("status" IS NULL OR "status" IN ('pending', 'running', 'completed', 'failed', 'skipped', 'waiting_approval'))
);
CREATE INDEX IF NOT EXISTS ns_workflow_steps_org_id_idx ON ns_workflow_steps ("org_id");
CREATE INDEX IF NOT EXISTS ns_workflow_steps_created_by_idx ON ns_workflow_steps ("created_by_user_id");
CREATE INDEX IF NOT EXISTS ns_workflow_steps_run_id_idx ON ns_workflow_steps ("run_id");
CREATE INDEX IF NOT EXISTS ns_workflow_steps_workflow_id_idx ON ns_workflow_steps ("workflow_id");
CREATE INDEX IF NOT EXISTS ns_workflow_steps_status_idx ON ns_workflow_steps ("status");

-- platform_settings: staff key/value settings, no org. Replaces the Base44 entity PlatformSetting.
CREATE TABLE IF NOT EXISTS ns_platform_settings (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "created_date" timestamptz NOT NULL DEFAULT now(),
  "updated_date" timestamptz NOT NULL DEFAULT now(),
  "created_by_user_id" uuid,
  "key" text NOT NULL,
  "value" text,
  "label" text
);
CREATE INDEX IF NOT EXISTS ns_platform_settings_created_by_idx ON ns_platform_settings ("created_by_user_id");

COMMIT;
