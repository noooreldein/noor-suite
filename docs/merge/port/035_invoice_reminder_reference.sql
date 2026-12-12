-- The second project reference typed twice: a reminder's invoice.
--
-- 001 created ns_invoices.id as text (the app's own ids: inv_...) and
-- ns_invoice_reminders.invoice_id as uuid. Nothing joined them, so nothing
-- complained at migration time; the first reminder written for a real invoice
-- would have failed on the insert instead, in the reminders scheduler, which is
-- exactly where nobody is watching.
--
-- Found by scanning every *_id column in the merged schema against the id of the
-- table it names: two columns disagree, ns_analysis_runs.project_id (fixed in
-- 034 by making the guard cast-safe) and this one. Everything else agrees.
--
-- Two changes:
--   1. the column becomes text, like ns_invoices.id;
--   2. a guard refuses a reminder whose invoice is not in the reminder's own
--      company, the same shape as the guards in 028 and 029, and it names the
--      constraint in the error so a failure says which rule refused it.
--
-- Idempotent.

BEGIN;

DO $$
DECLARE v_type text;
BEGIN
  SELECT data_type INTO v_type FROM information_schema.columns
   WHERE table_schema='public' AND table_name='ns_invoice_reminders' AND column_name='invoice_id';
  IF v_type = 'uuid' THEN
    ALTER TABLE public.ns_invoice_reminders ALTER COLUMN invoice_id TYPE text USING invoice_id::text;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ns_invoice_reminder_invoice_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.invoice_id IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_invoices i
    WHERE i.id::text = NEW.invoice_id::text AND i.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION 'ns_invoice_reminders_invoice_in_org: invoice % is not an invoice of company %',
      NEW.invoice_id, NEW.org_id
      USING ERRCODE = 'foreign_key_violation',
            CONSTRAINT = 'ns_invoice_reminders_invoice_in_org';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS ns_invoice_reminders_invoice_guard ON public.ns_invoice_reminders;
CREATE TRIGGER ns_invoice_reminders_invoice_guard
  BEFORE INSERT OR UPDATE OF invoice_id, org_id ON public.ns_invoice_reminders
  FOR EACH ROW EXECUTE FUNCTION public.ns_invoice_reminder_invoice_guard();

COMMIT;
