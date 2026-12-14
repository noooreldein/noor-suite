-- A bank reference is the only thing a statement line can be matched on, so it has to
-- exist and it has to be unique.
--
-- Reconciliation's first question is not how to import a statement, it is what a
-- statement line is allowed to match. Today a payment carries an optional, free-typed
-- reference and a random id, so nothing in the Suite answers to the number the customer
-- quoted to their bank. A matching screen built on that teaches the accountant to click
-- through warnings.
--
-- Two rules, both cheap now and expensive later:
--   * money that arrives by transfer or cheque carries a reference, because cash in a
--     drawer is the only collection with no counterparty document;
--   * a reference, when present, is unique per company — one bank line cannot settle two
--     invoices, and a duplicate reference is a typo or a double entry, never both.

ALTER TABLE public.ns_payments
  DROP CONSTRAINT IF EXISTS ns_payments_reference_required;
ALTER TABLE public.ns_payments
  ADD CONSTRAINT ns_payments_reference_required
  CHECK (method = 'cash' OR (reference IS NOT NULL AND length(btrim(reference)) > 0));

CREATE UNIQUE INDEX IF NOT EXISTS ns_payments_reference_unique
  ON public.ns_payments (org_id, lower(btrim(reference)))
  WHERE reference IS NOT NULL AND length(btrim(reference)) > 0;
