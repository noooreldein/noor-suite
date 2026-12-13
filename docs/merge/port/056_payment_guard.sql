-- A collection cannot take more than the invoice still owes, and the database decides.
--
-- The screen refuses it too (src/lib/payments.ts), but a rule that lives only in the
-- screen is a rule a stale tab, a retry or a second device can walk around. The
-- restaurant's drawer learned the same lesson: the expected figure is computed where
-- the money is, not where the button is.
--
-- This is a trigger rather than a check constraint because the answer depends on the
-- invoice and on the other payments, neither of which a CHECK can see.

CREATE OR REPLACE FUNCTION public.ns_payment_guard()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_total numeric;
  v_already numeric;
BEGIN
  SELECT COALESCE(total, 0) INTO v_total
    FROM public.ns_invoice_docs
   WHERE org_id = NEW.org_id AND id = NEW.invoice_id;

  IF v_total IS NULL THEN
    -- an invoice that does not exist cannot be collected against
    RAISE EXCEPTION 'invoice % does not exist in company %', NEW.invoice_id, NEW.org_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  SELECT COALESCE(sum(amount), 0) INTO v_already
    FROM public.ns_payments
   WHERE org_id = NEW.org_id AND invoice_id = NEW.invoice_id AND id <> NEW.id;

  IF v_already + NEW.amount > v_total + 0.005 THEN
    RAISE EXCEPTION 'collection of % exceeds the % still owed on invoice %', NEW.amount, round(v_total - v_already, 2), NEW.invoice_id
      USING ERRCODE = 'check_violation',
            HINT = 'collect the outstanding balance or less';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ns_payment_guard ON public.ns_payments;
CREATE TRIGGER ns_payment_guard
  BEFORE INSERT OR UPDATE OF amount ON public.ns_payments
  FOR EACH ROW EXECUTE FUNCTION public.ns_payment_guard();
