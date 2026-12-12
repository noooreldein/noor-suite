-- The project reference, typed twice.
--
-- 026 created ns_analysis_runs and ns_blueprints in one file, and gave their
-- project reference two different types: ns_analysis_runs.project_id is text,
-- ns_blueprints.project_id is uuid. ns_projects.id is uuid, so the blueprints
-- side is the one that matches; the runs side is the odd one.
--
-- The project guard from the merge review compares `p.id::text = NEW.project_id`,
-- which is correct for the runs table and a hard error for the blueprints table:
-- "operator does not exist: text = uuid". Every blueprint write in cloud mode
-- therefore failed with 42883 while the analysis itself ran and the screen showed
-- a blueprint that had never been saved. Found by the browser proof, not by a
-- unit test, because nothing in visitor mode writes that row to Postgres.
--
-- One change: the guard compares both sides as text, so it is correct whatever
-- type the column has.
--
-- The obvious second change — align ns_analysis_runs.project_id to uuid — was
-- tried and reverted. The ported app updates a run by PATCHing project_id as a
-- JSON string, and PostgREST sends it to Postgres as text, so a uuid column
-- rejects the update with 42804 while the insert still works: the analysis would
-- run, save, and then fail on every status write. The two columns stay as 026
-- shipped them; this function is the seam that absorbs the difference, and a
-- test in docs/merge/PORT-NOTES.md pins that both writers go through it.
--
-- Numbered after the merge agent's 033, because 030 and 031 were already taken
-- by the payroll function and the typed reference guards by the time this landed.
--
-- Idempotent.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_analysis_project_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- both sides as text: the two tables this guards do not agree on the type
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_projects p
    WHERE p.id::text = NEW.project_id::text AND p.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION 'project % is not a project of company %', NEW.project_id, NEW.org_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
