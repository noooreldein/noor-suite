-- One type per id.
--
-- Two references disagreed with the id they name:
--   ns_analysis_runs.project_id was text while ns_projects.id is uuid
--   ns_invoice_reminders.invoice_id was uuid while ns_invoices.id is text
-- The database cannot tie columns of different types, so every guard around them
-- had to cast, and the first write that crossed the two failed with an operator
-- error that reads like a bug in the writer rather than a type mistake in the
-- schema. ns_blueprints.project_id was already uuid and is correct.
--
-- The rule, and it is the one to keep: a reference column takes the type of the
-- id it names. Casts in guards are a symptom, not a fix.
--
-- tests/sql/reference-types.sh checks this for every reference the app writes,
-- and CI runs it, so the next column of this kind is caught by the build.

BEGIN;

-- the analysis tables name a project, and a project's id is a uuid
ALTER TABLE public.ns_analysis_runs
  ALTER COLUMN project_id TYPE uuid USING project_id::uuid;

-- a reminder names an invoice, and an invoice's id is text
ALTER TABLE public.ns_invoice_reminders
  ALTER COLUMN invoice_id TYPE text USING invoice_id::text;

-- the guard no longer needs the cast: both sides are uuid now
CREATE OR REPLACE FUNCTION public.ns_analysis_project_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_projects p
    WHERE p.id = NEW.project_id AND p.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION 'project % is not a project of company %', NEW.project_id, NEW.org_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
