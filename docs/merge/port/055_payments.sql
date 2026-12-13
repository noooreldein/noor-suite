-- Collecting money is a document.
--
-- An invoice's status used to be typed: the sales list wrote status:'paid' and nothing
-- else happened. No amount, no date, no method, no name, no receipt, no entry — so cash
-- received never reached the ledger and an invoice could be "paid" without any money
-- having moved.
--
-- A payment is a row here. The invoice's status is derived from the payments against it
-- (see src/lib/payments.ts), never stored independently, so the two cannot disagree.
-- The journal entry is written by the same client call that writes the payment, so the
-- ledger is told the same story as the invoice.

CREATE TABLE IF NOT EXISTS public.ns_payments (
  id text NOT NULL,
  org_id text NOT NULL,
  invoice_id text NOT NULL,
  partner_id text,
  paid_on date NOT NULL,
  amount numeric(14,2) NOT NULL,
  method text NOT NULL,
  reference text,
  note text,
  taken_by uuid,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT ns_payments_pkey PRIMARY KEY (org_id, id),
  CONSTRAINT ns_payments_amount_is_money CHECK (amount > 0),
  CONSTRAINT ns_payments_method_known CHECK (method IN ('cash', 'bank', 'cheque'))
);

CREATE INDEX IF NOT EXISTS ns_payments_invoice ON public.ns_payments (org_id, invoice_id);

ALTER TABLE public.ns_payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ns_payments_read ON public.ns_payments;
CREATE POLICY ns_payments_read ON public.ns_payments
  FOR SELECT USING (org_id IN (SELECT public.ns_my_orgs()));

-- whoever can raise an invoice can collect against it
DROP POLICY IF EXISTS ns_payments_write ON public.ns_payments;
CREATE POLICY ns_payments_write ON public.ns_payments
  FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text, 'cashier'::text, 'sales'::text])));

-- What is still owed on an invoice, computed by the database rather than by the screen
-- that happens to be open.
CREATE OR REPLACE FUNCTION public.ns_invoice_outstanding(p_org text, p_invoice text, p_total numeric)
RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT GREATEST(0, round(p_total - COALESCE((
    SELECT sum(amount) FROM public.ns_payments
     WHERE org_id = p_org AND invoice_id = p_invoice
  ), 0), 2));
$$;

REVOKE ALL ON FUNCTION public.ns_invoice_outstanding(text, text, numeric) FROM PUBLIC;
