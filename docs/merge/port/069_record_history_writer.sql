-- The record history needs a writer, not only a reader.
--
-- ns_aud_activity has been read by the app and written by nothing since the merge:
-- the old app wrote it through ns_misc_sync, and the merged app collects money
-- through ns_payment_save, which writes the payment, the invoice's collected total
-- and the journal entry and told no one.
--
-- A trigger rather than a change to the function: the collection path is guarded and
-- gated, and restating a function to add one insert is how a guard gets dropped by
-- accident. The trigger writes one row per payment, keyed on the payment's own id so a
-- retry cannot write it twice.
CREATE OR REPLACE FUNCTION public.ns_payment_activity() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  INSERT INTO public.ns_aud_activity (id, org_id, user_id, at, actor, kind, ref, text, total, doc, doc_type)
  VALUES ('act_pay_' || NEW.id, NEW.org_id, NEW.taken_by, COALESCE(NEW.created_at, now()),
          NULL, 'collection', NEW.invoice_id, NEW.note, NEW.amount, NEW.id, 'payment')
  ON CONFLICT (org_id, id) DO NOTHING;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS ns_payment_activity_t ON public.ns_payments;
CREATE TRIGGER ns_payment_activity_t
  AFTER INSERT ON public.ns_payments
  FOR EACH ROW EXECUTE FUNCTION public.ns_payment_activity();

-- what the history tab reads: one record's own rows, newest first. A plain index on
-- (org_id, ref, at) rather than a new function, because the read is the app's own
-- query and the scope is the row policies' job.
CREATE INDEX IF NOT EXISTS ns_aud_activity_ref_idx ON public.ns_aud_activity (org_id, ref, at DESC);
