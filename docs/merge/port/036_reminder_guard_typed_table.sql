-- The JSONB reference guard assumed every table it is attached to has `data`.
--
-- 029 tied the JSONB references the app writes, with the mapping on the trigger
-- and one function serving all of them. The list included ns_reminders, which is
-- not a JSONB collection: it is the typed table the reminders scheduler writes
-- (id, org_id, invoice_id, kind, due_date, run_for). So the function ran
-- `NEW.data ? 'invoiceId'` on a row that has no such column and raised
-- "record \"new\" has no field \"data\"", and every reminder the scheduler tried
-- to write failed. The scheduler's own script is the only writer, and nothing was
-- watching it, so the guard sat there refusing every insert.
--
-- Three changes:
--   1. the function reads the document through to_jsonb(NEW), so a table without
--      a data column skips the guard instead of raising. A guard that cannot read
--      the document has nothing to check; it must not be the thing that fails.
--   2. the ns_reminders entry leaves the JSONB list, because it never belonged
--      there.
--   3. the reminder's invoice is tied properly, as a typed reference: invoice_id
--      must be a sale/purchase document of the reminder's own company. The
--      scheduler writes ids from ns_invoice_docs, not ns_invoices.
--
-- Idempotent.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_jsonb_ref_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pair text;
  key_name text;
  target text;
  doc jsonb;
  v_ref text;
  found int;
BEGIN
  -- to_jsonb(NEW), not NEW.data: a table in this schema may be typed rather than
  -- a JSONB collection, and the guard must skip it rather than fail on it.
  doc := to_jsonb(NEW) -> 'data';
  IF doc IS NULL THEN
    RETURN NEW;
  END IF;
  FOREACH pair IN ARRAY string_to_array(array_to_string(TG_ARGV, ','), ',') LOOP
    key_name := split_part(pair, ':', 1);
    target := split_part(pair, ':', 2);
    IF NOT (doc ? key_name) THEN
      CONTINUE;
    END IF;
    v_ref := nullif(doc ->> key_name, '');
    IF v_ref IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('SELECT 1 FROM public.%I WHERE id = $1 AND org_id = $2', target)
      INTO found USING v_ref, NEW.org_id;
    IF found IS NULL THEN
      RAISE EXCEPTION '%: %.% names % % which is not a row of this company', TG_NAME, TG_TABLE_NAME, key_name, target, v_ref
        USING ERRCODE = '23503',
              HINT = format('Create the %s row in this company first, or clear %s on this row.', target, key_name);
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS ns_reminders_ref_guard ON public.ns_reminders;

CREATE OR REPLACE FUNCTION public.ns_reminders_invoice_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.invoice_id IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ns_invoice_docs d
    WHERE d.id::text = NEW.invoice_id::text AND d.org_id = NEW.org_id
  ) THEN
    RAISE EXCEPTION 'ns_reminders_invoice_in_org: invoice % is not a document of company %',
      NEW.invoice_id, NEW.org_id
      USING ERRCODE = 'foreign_key_violation',
            CONSTRAINT = 'ns_reminders_invoice_in_org';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS ns_reminders_invoice_guard ON public.ns_reminders;
CREATE TRIGGER ns_reminders_invoice_guard
  BEFORE INSERT OR UPDATE OF invoice_id, org_id ON public.ns_reminders
  FOR EACH ROW EXECUTE FUNCTION public.ns_reminders_invoice_guard();

COMMIT;
