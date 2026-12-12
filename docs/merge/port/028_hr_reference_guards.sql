-- The HR reference tie.
--
-- The Suite keeps HR in JSONB collection rows (ns_employees, ns_leaves,
-- ns_advances, ns_attendance): id, org_id, user_id, data. The port also brought
-- typed tables (ns_hr_employees, ns_hr_leaves, ns_hr_advances) with real foreign
-- keys, but nothing writes them yet — the app's store writes the JSONB rows.
--
-- That leaves one hole the cloud proof found: a leave could name any employee id,
-- including an employee that does not exist, or one belonging to another company.
-- RLS stops the row from being written into the wrong org, but it says nothing
-- about an id inside the row's own JSON.
--
-- This file closes it where the data is: a trigger on the three tables that carry
-- an employee reference in `data`, refusing any row whose employeeId is not an
-- employee of the same org. It ties the reference without moving the write path,
-- so the app keeps writing what it writes and the database stops the orphan.
--
-- Idempotent. Existing rows are not revalidated (a trigger only sees new writes);
-- a database that already has an orphan keeps it until it is edited.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_jsonb_employee_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_employee text;
BEGIN
  -- only rows that actually carry a reference are checked
  IF NEW.data IS NULL OR NOT (NEW.data ? 'employeeId') THEN
    RETURN NEW;
  END IF;
  v_employee := nullif(NEW.data ->> 'employeeId', '');
  IF v_employee IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_employees e
    WHERE e.id = v_employee AND e.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION '%: employee % is not an employee of org %', TG_NAME, v_employee, NEW.org_id
      USING ERRCODE = '23503',
            HINT = 'The employee must exist in this company before a leave, advance or attendance row can name it.';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ns_leaves', 'ns_advances', 'ns_attendance'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_employee_guard', t);
      EXECUTE format(
        'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_employee_guard()',
        t || '_employee_guard', t
      );
    END IF;
  END LOOP;
END $$;

COMMIT;
