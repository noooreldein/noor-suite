#!/bin/sh
# Does every reference column agree with the id it names?
#
#   PGHOST=... PGUSER=... sh tests/sql/reference-types.sh
#
# A row that names another row is only as good as the two columns' types. When a
# child column is uuid and the parent's id is text, the database will not tie
# them, and the first write that crosses the two fails with an operator error
# that reads like a bug in the writer — which is exactly how
# ns_blueprints.project_id and ns_invoice_reminders.invoice_id were found.
#
# The map is explicit on purpose: the app names its references in its own code,
# and guessing the parent from the column name (project_id -> ns_projects) misses
# every table whose name is not the column's plural.
set -eu

fail=0

check() {
  child=$1; col=$2; parent=$3
  got=$(psql -qtA -c "
    SELECT c.data_type || ' vs ' || p.data_type || CASE WHEN c.data_type = p.data_type THEN ' ok' ELSE ' MISMATCH' END
    FROM information_schema.columns c
    JOIN information_schema.columns p
      ON p.table_schema = 'public' AND p.table_name = '$parent' AND p.column_name = 'id'
    WHERE c.table_schema = 'public' AND c.table_name = '$child' AND c.column_name = '$col'
      AND c.data_type <> p.data_type
    LIMIT 1")
  if [ -n "$got" ]; then
    echo "reference-types: $child.$col -> $parent.id  $got"
    fail=1
  fi
}

# staff
check ns_hr_leaves        employee_id  ns_hr_employees
check ns_hr_advances      employee_id  ns_hr_employees
check ns_hr_payroll_lines employee_id  ns_hr_employees
# stock and sales
check ns_stock_movements  product_id   ns_products
check ns_stock_movements  branch_id    ns_op_branches
check ns_product_stock    product_id   ns_products
check ns_invoice_lines    invoice_id   ns_invoice_docs
check ns_invoice_lines    product_id   ns_products
# operations
check ns_wo_work_orders   customer_id  ns_partners
check ns_wo_work_orders   invoice_id   ns_invoices
check ns_purchase_order_lines order_id ns_purchase_order_docs
check ns_op_shifts        org_id       ns_members
# the two the report found
check ns_blueprints       project_id   ns_projects
check ns_analysis_runs    project_id   ns_projects
check ns_invoice_reminders invoice_id  ns_invoices
check ns_quotations       project_id   ns_projects
check ns_files            ref          ns_invoices

if [ "$fail" = "1" ]; then
  echo "reference-types: FAILED — a reference column and the id it names disagree on type"
  exit 1
fi
echo "reference-types: OK — every reference column matches the type of the id it names"
