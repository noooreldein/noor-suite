-- A match is assigned once and never re-derived.
--
-- The reconciliation screen reads a bank statement and matches each line to one
-- collection. Until now confirming a match wrote nothing, so the same payment was
-- offered again on the next import and the screen could never say which lines had
-- already been dealt with. Two columns hold the assignment: when it was made, and the
-- bank's own reference for the line it was made against.
--
-- The rules live here, not in the screen: a stale tab, a retry or a second device can
-- walk around a rule that only exists in a component. What the database refuses:
--   * half a match (a date with no reference, or a reference with no date);
--   * re-pointing a payment that is already reconciled at a different line.

ALTER TABLE public.ns_payments ADD COLUMN IF NOT EXISTS reconciled_at timestamp with time zone;
ALTER TABLE public.ns_payments ADD COLUMN IF NOT EXISTS reconciled_ref text;

ALTER TABLE public.ns_payments DROP CONSTRAINT IF EXISTS ns_payments_reconciled_pair;
ALTER TABLE public.ns_payments ADD CONSTRAINT ns_payments_reconciled_pair
  CHECK ((reconciled_at IS NULL) = (reconciled_ref IS NULL));

CREATE OR REPLACE FUNCTION public.ns_payment_reconcile_once()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  -- clearing both is how an accountant undoes a wrong match; moving a settled one to a
  -- different line is not a correction, it is a second assignment
  IF OLD.reconciled_at IS NOT NULL
     AND NEW.reconciled_at IS NOT NULL
     AND (NEW.reconciled_at <> OLD.reconciled_at OR COALESCE(NEW.reconciled_ref, '') <> COALESCE(OLD.reconciled_ref, '')) THEN
    RAISE EXCEPTION 'payment % is already reconciled against line %', OLD.id, OLD.reconciled_ref
      USING ERRCODE = 'check_violation',
            HINT = 'clear the existing match before assigning a different one';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ns_payment_reconcile_once ON public.ns_payments;
CREATE TRIGGER ns_payment_reconcile_once
  BEFORE UPDATE ON public.ns_payments
  FOR EACH ROW EXECUTE FUNCTION public.ns_payment_reconcile_once();

CREATE INDEX IF NOT EXISTS ns_payments_reconciled_ref
  ON public.ns_payments (org_id, reconciled_ref)
  WHERE reconciled_ref IS NOT NULL;
