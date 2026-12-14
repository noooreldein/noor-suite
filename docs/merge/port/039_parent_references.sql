-- Deleting a parent must not leave children pointing at nothing.
--
-- 031 tied the typed reference columns to the right *type*, and 032 added
-- delete-side guards for the JSONB rows, but a bare text column ties nothing: an
-- employee could be deleted and leave leaves, advances and payroll lines naming
-- an id that no longer exists, and the screen would keep showing them.
--
-- These are real foreign keys, composite on (id, org_id) so a row in one company
-- cannot name a parent in another, and ON DELETE RESTRICT so the delete is
-- refused with a reason instead of quietly orphaning the children.
--
-- The branch references are deliberately not here: ns_stock_movements.branch_id
-- and ns_product_stock.branch_id hold the app's logical branch keys ('main' for
-- the first branch of a company), not the ids in ns_branches, so 16,758 rows
-- name no branch row at all. A key there would refuse every insert. That column
-- needs a mapping before it can be tied, and that is a separate change.

BEGIN;

-- the parents need a key a composite foreign key can point at
CREATE UNIQUE INDEX IF NOT EXISTS ns_hr_employees_id_org_key ON public.ns_hr_employees (id, org_id);
CREATE UNIQUE INDEX IF NOT EXISTS ns_catalog_products_id_org_key ON public.ns_catalog_products (id, org_id);
CREATE UNIQUE INDEX IF NOT EXISTS ns_business_partners_id_org_key ON public.ns_business_partners (id, org_id);

ALTER TABLE public.ns_hr_leaves DROP CONSTRAINT IF EXISTS ns_hr_leaves_employee_fk;
ALTER TABLE public.ns_hr_leaves ADD CONSTRAINT ns_hr_leaves_employee_fk
  FOREIGN KEY (employee_id, org_id) REFERENCES public.ns_hr_employees (id, org_id) ON DELETE RESTRICT;

ALTER TABLE public.ns_hr_advances DROP CONSTRAINT IF EXISTS ns_hr_advances_employee_fk;
ALTER TABLE public.ns_hr_advances ADD CONSTRAINT ns_hr_advances_employee_fk
  FOREIGN KEY (employee_id, org_id) REFERENCES public.ns_hr_employees (id, org_id) ON DELETE RESTRICT;

ALTER TABLE public.ns_hr_payroll_lines DROP CONSTRAINT IF EXISTS ns_hr_payroll_lines_employee_fk;
ALTER TABLE public.ns_hr_payroll_lines ADD CONSTRAINT ns_hr_payroll_lines_employee_fk
  FOREIGN KEY (employee_id, org_id) REFERENCES public.ns_hr_employees (id, org_id) ON DELETE RESTRICT;

ALTER TABLE public.ns_stock_movements DROP CONSTRAINT IF EXISTS ns_stock_movements_product_fk;
ALTER TABLE public.ns_stock_movements ADD CONSTRAINT ns_stock_movements_product_fk
  FOREIGN KEY (product_id, org_id) REFERENCES public.ns_catalog_products (id, org_id) ON DELETE RESTRICT;

ALTER TABLE public.ns_wo_work_orders DROP CONSTRAINT IF EXISTS ns_wo_work_orders_customer_fk;
ALTER TABLE public.ns_wo_work_orders ADD CONSTRAINT ns_wo_work_orders_customer_fk
  FOREIGN KEY (customer_id, org_id) REFERENCES public.ns_business_partners (id, org_id) ON DELETE RESTRICT;

ALTER TABLE public.ns_purchase_order_docs DROP CONSTRAINT IF EXISTS ns_purchase_order_docs_supplier_fk;
ALTER TABLE public.ns_purchase_order_docs ADD CONSTRAINT ns_purchase_order_docs_supplier_fk
  FOREIGN KEY (supplier_id, org_id) REFERENCES public.ns_business_partners (id, org_id) ON DELETE RESTRICT;

-- The typed guards from 031 were pointed at the tables the app used to write.
--
-- ns_stock_movements.product_id was checked against ns_products, and
-- ns_wo_work_orders.customer_id against ns_partners. The app stopped writing
-- both: a product goes to ns_catalog_products through ns_product_upsert, and a
-- customer to ns_business_partners. So the guard refused the ordinary case: a
-- product made in the app could not be given a stock movement, with an error
-- naming a table the person had never heard of. Found by writing a stock
-- movement for a product this schema had just created.
--
-- branch_id comes off the guard rather than moving to ns_branches: it holds the
-- app's logical branch key ('main'), not a branch id, so no table can validate it
-- and a guard there would refuse every insert.
DROP TRIGGER IF EXISTS ns_stock_movements_typed_ref_guard ON public.ns_stock_movements;
CREATE TRIGGER ns_stock_movements_typed_ref_guard BEFORE INSERT OR UPDATE ON public.ns_stock_movements
  FOR EACH ROW EXECUTE FUNCTION ns_typed_ref_guard('product_id:ns_catalog_products');

DROP TRIGGER IF EXISTS ns_wo_work_orders_typed_ref_guard ON public.ns_wo_work_orders;
CREATE TRIGGER ns_wo_work_orders_typed_ref_guard BEFORE INSERT OR UPDATE ON public.ns_wo_work_orders
  FOR EACH ROW EXECUTE FUNCTION ns_typed_ref_guard('customer_id:ns_business_partners');

COMMIT;
