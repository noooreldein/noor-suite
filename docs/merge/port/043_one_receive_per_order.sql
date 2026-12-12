-- A purchase order could be received twice.
--
-- Receiving books a purchase invoice and adds the stock. Nothing tied the
-- invoice to the order, so two clicks — two sessions, or one person on two
-- devices — produced two invoices for one order and doubled the stock. Found by
-- receiving the same order from two sessions: PUR-2026-000298 and
-- PUR-2026-000299 for one order.
--
-- The note on a received order is "أمر شراء #<the order number>", and an order
-- number is unique inside a company, so one live purchase invoice per order is a
-- rule the database can hold. Cancelled invoices sit outside it: a cancelled
-- receipt must not stop the order being received again.

BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS ns_invoice_docs_one_receive_per_order
  ON public.ns_invoice_docs (org_id, note)
  WHERE kind = 'purchase' AND status <> 'cancelled' AND note IS NOT NULL;

COMMIT;
