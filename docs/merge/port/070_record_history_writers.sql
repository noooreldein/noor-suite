-- History for the records a person actually changes, not only the one that takes money.
--
-- 069 gave the invoice a writer. The original gap named a cancelled payroll run, and a
-- quotation's decision and a purchase order's approval are the other three a business
-- asks about. All three are a status change, so one trigger function serves them:
--
--   ns_status_activity()  — writes a row when `status` changes, with the old and the new
--                           value in `text`, keyed on the record and the new status so a
--                           record that moves back and forth keeps every move.
--
-- The row's id includes the transition count, not just the record and the status, so a
-- quotation that goes sent → changes_requested → sent twice is three rows rather than one
-- row overwritten. That is the difference between a log and a last-writer column.
CREATE OR REPLACE FUNCTION public.ns_status_activity() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_kind text := TG_ARGV[0];
  v_seq integer;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  -- a per-record sequence, so every transition gets its own row and a re-run is a no-op
  -- NEW.id is uuid on the ported tables and text on the Suite's own, so the reference
  -- is cast once here rather than assumed
  SELECT count(*) + 1 INTO v_seq
    FROM public.ns_aud_activity
   WHERE org_id = NEW.org_id AND ref = NEW.id::text AND kind = v_kind;

  INSERT INTO public.ns_aud_activity (id, org_id, user_id, at, actor, kind, ref, text, total, doc, doc_type)
  VALUES ('act_' || v_kind || '_' || NEW.id::text || '_' || v_seq, NEW.org_id, NULL, now(), NULL, v_kind, NEW.id::text,
          COALESCE(OLD.status, '—') || ' → ' || COALESCE(NEW.status, '—'),
          -- the amount is read through the row as json, because the tables this fires on
          -- do not all have a `total` column and a trigger that names one that is missing
          -- fails at the first project
          COALESCE((to_jsonb(NEW)->>'total')::numeric, 0), NEW.id::text, v_kind)
  ON CONFLICT (org_id, id) DO NOTHING;
  RETURN NEW;
END $$;

-- the payroll run: cancelled is the case the gap was written about
DROP TRIGGER IF EXISTS ns_payroll_status_activity_t ON public.ns_hr_payroll_runs;
CREATE TRIGGER ns_payroll_status_activity_t
  AFTER UPDATE OF status ON public.ns_hr_payroll_runs
  FOR EACH ROW EXECUTE FUNCTION public.ns_status_activity('payroll');

-- a quotation: sent, accepted, rejected, changes requested, revised
DROP TRIGGER IF EXISTS ns_quotation_status_activity_t ON public.ns_quotations;
CREATE TRIGGER ns_quotation_status_activity_t
  AFTER UPDATE OF status ON public.ns_quotations
  FOR EACH ROW EXECUTE FUNCTION public.ns_status_activity('quotation');

-- a project: draft, submitted, analyzing, needs_input, completed, archived — the states a
-- customer asks about when a brief seems stuck
DROP TRIGGER IF EXISTS ns_project_status_activity_t ON public.ns_projects;
CREATE TRIGGER ns_project_status_activity_t
  AFTER UPDATE OF status ON public.ns_projects
  FOR EACH ROW EXECUTE FUNCTION public.ns_status_activity('project');

-- a purchase order: draft, approved, received, cancelled — the money and the
-- quantities lock once it is received, so the status change is the record of it
DROP TRIGGER IF EXISTS ns_po_status_activity_t ON public.ns_purchase_order_docs;
CREATE TRIGGER ns_po_status_activity_t
  AFTER UPDATE OF status ON public.ns_purchase_order_docs
  FOR EACH ROW EXECUTE FUNCTION public.ns_status_activity('purchase_order');
