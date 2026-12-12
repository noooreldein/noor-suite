-- Work orders could not be delivered at all, and could have been delivered twice.
--
-- Two defects, one screen:
--
-- 1. ns_work_orders_ref_guard checked invoiceId against ns_invoices, the JSONB
--    table invoices no longer write to. So every delivery was refused at commit
--    with "ns_work_orders.invoiceId names ns_invoices inv_... which is not a row
--    of this company", and the workshop could not issue an invoice for any order.
--    The guard now names ns_invoice_docs, where the invoice actually lands.
--
-- 2. The delivery's invoice id is minted per click, so two deliveries of the same
--    order would book two invoices and take the parts out of stock twice. The
--    note carries the order number, which is unique in a company, so one live
--    sale invoice per order is a rule the database can hold (the same shape as
--    043 for purchase orders).

BEGIN;

DROP TRIGGER IF EXISTS ns_work_orders_ref_guard ON public.ns_work_orders;
CREATE CONSTRAINT TRIGGER ns_work_orders_ref_guard
  AFTER INSERT OR UPDATE ON public.ns_work_orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION ns_jsonb_ref_guard('partnerId:ns_business_partners,invoiceId:ns_invoice_docs');

-- a reminder names an invoice too, and invoices are typed now
DROP TRIGGER IF EXISTS ns_reminders_ref_guard ON public.ns_reminders;
CREATE CONSTRAINT TRIGGER ns_reminders_ref_guard
  AFTER INSERT OR UPDATE ON public.ns_reminders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION ns_jsonb_ref_guard('invoiceId:ns_invoice_docs');

CREATE UNIQUE INDEX IF NOT EXISTS ns_invoice_docs_one_invoice_per_work_order
  ON public.ns_invoice_docs (org_id, note)
  WHERE kind = 'sale' AND status <> 'cancelled' AND note LIKE 'أمر تشغيل #%';

COMMIT;
