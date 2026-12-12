-- The JSONB reference guards were pointed at the tables the app stopped writing.
--
-- 028 and 029 guard ids inside the JSONB rows, but they name ns_products and
-- ns_partners, the tables the app used before products and partners moved to
-- ns_catalog_products and ns_business_partners. So the ordinary case was
-- refused: adding stock to a product created in the app came back as
--   ns_stock_moves_ref_guard: ns_stock_moves.productId names ns_products ... which
--   is not a row of this company
-- and the stock never moved. Same shape as the typed guards fixed in 039.
--
-- The branch pairs are left alone: those columns hold real branch ids where they
-- are set at all, and ns_branches is still the table they name.

BEGIN;

DROP TRIGGER IF EXISTS ns_stock_moves_ref_guard ON public.ns_stock_moves;
CREATE CONSTRAINT TRIGGER ns_stock_moves_ref_guard
  AFTER INSERT OR UPDATE ON public.ns_stock_moves
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION ns_jsonb_ref_guard('productId:ns_catalog_products,branchId:ns_branches');

DROP TRIGGER IF EXISTS ns_invoices_ref_guard ON public.ns_invoices;
CREATE CONSTRAINT TRIGGER ns_invoices_ref_guard
  AFTER INSERT OR UPDATE ON public.ns_invoices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION ns_jsonb_ref_guard('partnerId:ns_business_partners,branchId:ns_branches,shiftId:ns_shifts');

DROP TRIGGER IF EXISTS ns_leads_ref_guard ON public.ns_leads;
CREATE CONSTRAINT TRIGGER ns_leads_ref_guard
  AFTER INSERT OR UPDATE ON public.ns_leads
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION ns_jsonb_ref_guard('partnerId:ns_business_partners');

DROP TRIGGER IF EXISTS ns_purchase_orders_ref_guard ON public.ns_purchase_orders;
CREATE CONSTRAINT TRIGGER ns_purchase_orders_ref_guard
  AFTER INSERT OR UPDATE ON public.ns_purchase_orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION ns_jsonb_ref_guard('partnerId:ns_business_partners,branchId:ns_branches');

DROP TRIGGER IF EXISTS ns_work_orders_ref_guard ON public.ns_work_orders;
CREATE CONSTRAINT TRIGGER ns_work_orders_ref_guard
  AFTER INSERT OR UPDATE ON public.ns_work_orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION ns_jsonb_ref_guard('partnerId:ns_business_partners,invoiceId:ns_invoices');

COMMIT;
