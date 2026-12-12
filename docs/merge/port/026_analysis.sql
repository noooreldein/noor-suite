-- The analysis engine's tables, in this schema.
--
-- Two tables, not four. The business app kept agent_runs, blueprints,
-- project_activitys and approval_requests; here:
--   * the project already exists (ns_projects, the client-project row);
--   * the activity trail reuses ns_activity, the Suite's own log, so a reader
--     sees analysis events beside every other change instead of in a second log;
--   * approval_requests has no counterpart because the Suite has no platform
--     operator to approve for a client. The blueprint's review is a column pair
--     on ns_blueprints (reviewed_by / reviewed_at / review_note), decided by the
--     company's owner or manager.
--
-- TENANCY: org_id is TEXT, like every other table here, and the policies call
-- this schema's helpers. No company_id mirror: the row's org is the answer.
--
-- IDS: text ids minted by the app (the Suite's uid()), not uuid, so a row that
-- exists locally in visitor mode keeps its id when it is pushed to the cloud.

BEGIN;

-- ---------------------------------------------------------------------------
-- ns_analysis_runs — one row per specialist per project, in order.
-- Replaces the business app's agent_runs.
CREATE TABLE IF NOT EXISTS ns_analysis_runs (
  id             text PRIMARY KEY,
  org_id         text NOT NULL,
  project_id     text NOT NULL,
  created_by_user_id text,                       -- auth.users(id), not declared as a FK (see port 001)
  agent_id       text NOT NULL,
  agent_name     text NOT NULL,
  "order"        integer NOT NULL CHECK ("order" >= 1 AND "order" <= 20),
  status         text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'queued', 'running', 'completed', 'failed')),
  attempts       integer NOT NULL DEFAULT 0,
  depends_on     text[] NOT NULL DEFAULT '{}',
  summary        text,
  output         text,                            -- the normalised AgentOutput, JSON-encoded
  error          text,
  started_at     timestamptz,
  completed_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, agent_id)
);
CREATE INDEX IF NOT EXISTS ns_analysis_runs_org_idx ON ns_analysis_runs (org_id);
CREATE INDEX IF NOT EXISTS ns_analysis_runs_project_idx ON ns_analysis_runs (project_id, "order");

-- ---------------------------------------------------------------------------
-- ns_blueprints — the report, one row per version.
-- Replaces the business app's blueprints.
CREATE TABLE IF NOT EXISTS ns_blueprints (
  id             text PRIMARY KEY,
  org_id         text NOT NULL,
  project_id     text NOT NULL,
  created_by_user_id text,
  title          text NOT NULL,
  language       text NOT NULL DEFAULT 'ar' CHECK (language IN ('ar', 'en')),
  version        integer NOT NULL DEFAULT 1,
  status         text NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft', 'in_review', 'approved', 'rejected', 'changes_requested')),
  executive_summary text NOT NULL DEFAULT '',
  confidence     text NOT NULL DEFAULT 'medium' CHECK (confidence IN ('low', 'medium', 'high')),
  limitations    text NOT NULL DEFAULT '',
  assumptions    jsonb NOT NULL DEFAULT '[]'::jsonb,
  sections       jsonb NOT NULL DEFAULT '[]'::jsonb,   -- exactly the fifteen, in order
  financial_scenarios jsonb NOT NULL DEFAULT '[]'::jsonb,
  roadmap        jsonb NOT NULL DEFAULT '[]'::jsonb,
  recommended_services jsonb NOT NULL DEFAULT '[]'::jsonb,
  sources        jsonb NOT NULL DEFAULT '[]'::jsonb,
  reviewed_by    text,
  reviewed_at    timestamptz,
  review_note    text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ns_blueprints_org_idx ON ns_blueprints (org_id);
CREATE INDEX IF NOT EXISTS ns_blueprints_project_idx ON ns_blueprints (project_id, version DESC);

-- ---------------------------------------------------------------------------
-- Row level security.
--
-- Rules, stated once:
--   1. Read is membership of the org: the analysis is the company's own work.
--   2. Write is the owner or manager: they are the ones who start a run and the
--      ones who decide on the report. A cashier cannot burn the company's model
--      budget by starting an analysis.
--   3. The model itself is called by the ai-api service, which holds the key and
--      never appears in these policies. No policy here grants anything to a
--      provider.
ALTER TABLE ns_analysis_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_analysis_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_analysis_runs_read ON ns_analysis_runs;
CREATE POLICY ns_analysis_runs_read ON ns_analysis_runs FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_analysis_runs_write ON ns_analysis_runs;
CREATE POLICY ns_analysis_runs_write ON ns_analysis_runs FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner', 'manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner', 'manager'])));

ALTER TABLE ns_blueprints ENABLE ROW LEVEL SECURITY;
ALTER TABLE ns_blueprints FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_blueprints_read ON ns_blueprints;
CREATE POLICY ns_blueprints_read ON ns_blueprints FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_blueprints_write ON ns_blueprints;
CREATE POLICY ns_blueprints_write ON ns_blueprints FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner', 'manager'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner', 'manager'])));

COMMIT;

-- ---------------------------------------------------------------------------
-- The project a run or a blueprint points at must be the same company's
-- project. The policies protect the row, but nothing stopped a row in my
-- company from naming a project id that belongs to someone else, and a
-- reference is data too.
--
-- ns_projects is keyed by a uuid while these two tables keep text ids (a row
-- made offline keeps its id when it is pushed), so a foreign key cannot express
-- this. A trigger can, and it says which project and which company when it
-- refuses.
BEGIN;

ALTER TABLE public.ns_analysis_runs
  DROP CONSTRAINT IF EXISTS ns_analysis_runs_project_id_agent_id_key;
ALTER TABLE public.ns_analysis_runs
  DROP CONSTRAINT IF EXISTS ns_analysis_runs_org_project_agent_key;
ALTER TABLE public.ns_analysis_runs
  ADD CONSTRAINT ns_analysis_runs_org_project_agent_key UNIQUE (org_id, project_id, agent_id);

CREATE OR REPLACE FUNCTION public.ns_analysis_project_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_projects p
    WHERE p.id::text = NEW.project_id AND p.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION 'project % is not a project of company %', NEW.project_id, NEW.org_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS ns_analysis_runs_project_guard ON public.ns_analysis_runs;
CREATE TRIGGER ns_analysis_runs_project_guard
  BEFORE INSERT OR UPDATE ON public.ns_analysis_runs
  FOR EACH ROW EXECUTE FUNCTION public.ns_analysis_project_guard();

DROP TRIGGER IF EXISTS ns_blueprints_project_guard ON public.ns_blueprints;
CREATE TRIGGER ns_blueprints_project_guard
  BEFORE INSERT OR UPDATE ON public.ns_blueprints
  FOR EACH ROW EXECUTE FUNCTION public.ns_analysis_project_guard();

COMMIT;

-- ---------------------------------------------------------------------------
-- The grants. RLS decides which rows a member may touch; the grant decides
-- whether the role may touch the table at all, and without it every read is
-- 42501 "permission denied for table" no matter what the policy says. The
-- engine's migration enabled RLS and stopped there, so the screen it adds was
-- refused for the company's own owner.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_analysis_runs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_blueprints TO authenticated;
