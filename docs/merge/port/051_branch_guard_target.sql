-- The branch guards named a table the app does not write, and refused the
-- ordinary case: a sale with a branch.
--
-- 039 learned this once and said so in its own comment: branch_id holds the app's
-- logical branch key ('main', 'brn_5dd84eb478a9'), not an id in ns_branches, so
-- the branch reference was deliberately left off the guard. 042 then re-added
-- branchId:ns_branches on the JSONB tables with a note claiming ns_branches "is
-- still the table they name". That note was wrong, and it undid 039.
--
-- The two tables are the same concept with different id spaces:
--   ns_op_branches  the app's branch table; the client reads and writes it; ids
--                   are bare (main, brn_5dd84eb478a9).
--   ns_branches     the old JSONB table, ids org-prefixed for 77 of 78 companies
--                   (org_f657562482c84a68_main); a trigger mirrors it into
--                   ns_op_branches, so it is upstream, never downstream.
--
-- Measured before this change: 16,513 stock moves carry a branch id, all 16,513
-- resolve in ns_op_branches and none resolve in ns_branches. Not one stock move
-- carrying a branch had been written since 042 went in.
--
-- So the four branch pairs now name ns_op_branches, which is the only one of the
-- two that describes what the app writes. ns_branches stays as the archive it is;
-- its retirement is a separate decision.
--
-- Known, and left alone on purpose: 17 invoice rows carry a branch id that exists
-- in neither table (a branch deleted after the invoice was written). They are
-- accounting records, so they are not remapped — inventing a branch on an invoice
-- would put a wrong fact in the books. An update to one of them is refused with
-- 23503 naming the branch id and the table, which is the honest outcome until
-- someone decides what those invoices should say.

BEGIN;

DROP TRIGGER IF EXISTS ns_stock_moves_ref_guard ON public.ns_stock_moves;
CREATE CONSTRAINT TRIGGER ns_stock_moves_ref_guard
  AFTER INSERT OR UPDATE ON public.ns_stock_moves
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION ns_jsonb_ref_guard('productId:ns_catalog_products,branchId:ns_op_branches');

DROP TRIGGER IF EXISTS ns_invoices_ref_guard ON public.ns_invoices;
CREATE CONSTRAINT TRIGGER ns_invoices_ref_guard
  AFTER INSERT OR UPDATE ON public.ns_invoices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION ns_jsonb_ref_guard('partnerId:ns_business_partners,branchId:ns_op_branches,shiftId:ns_shifts');

DROP TRIGGER IF EXISTS ns_purchase_orders_ref_guard ON public.ns_purchase_orders;
CREATE CONSTRAINT TRIGGER ns_purchase_orders_ref_guard
  AFTER INSERT OR UPDATE ON public.ns_purchase_orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION ns_jsonb_ref_guard('partnerId:ns_business_partners,branchId:ns_op_branches');

DROP TRIGGER IF EXISTS ns_shifts_ref_guard ON public.ns_shifts;
CREATE CONSTRAINT TRIGGER ns_shifts_ref_guard
  AFTER INSERT OR UPDATE ON public.ns_shifts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION ns_jsonb_ref_guard('branchId:ns_op_branches');

COMMIT;
