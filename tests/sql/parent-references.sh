#!/bin/sh
# Does deleting a parent leave its children pointing at nothing?
#
#   PGHOST=... PGUSER=... sh tests/sql/parent-references.sh
#
# 031 tied the typed reference columns to the right type, and a type is not a tie:
# an employee could be deleted while leaves, advances and payroll lines still
# named it, and the screen kept listing them. This builds a database from the
# schema file, seeds a parent of each kind, and checks that the delete is refused
# while a child exists and succeeds when it does not. It also checks that a child
# in one company cannot name a parent in another.
set -eu

. "$(dirname "$0")/_preflight.sh"
DB=parent_refs
PSQL="psql -q -v ON_ERROR_STOP=1 -d $DB"

psql -q -c "drop database if exists $DB" -c "create database $DB"

$PSQL <<'SQL' >/dev/null
CREATE SCHEMA IF NOT EXISTS auth;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE TABLE IF NOT EXISTS auth.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE,
  encrypted_password text,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
SQL
$PSQL -f deploy/db/10-supabase-compat.sql >/dev/null
$PSQL -f docs/supabase-schema.sql >/dev/null

$PSQL <<'SQL'
DO $$
DECLARE ok boolean;
BEGIN
  INSERT INTO ns_orgs (id, name, owner_id) VALUES
    ('org_a', 'company a', '00000000-0000-4000-8000-000000000001'),
    ('org_b', 'company b', '00000000-0000-4000-8000-000000000001');

  -- an employee with a leave, an employee with nothing
  INSERT INTO ns_hr_employees (id, org_id, name) VALUES
    ('emp_used', 'org_a', 'used'), ('emp_free', 'org_a', 'free');
  INSERT INTO ns_hr_leaves (id, org_id, employee_id, leave_type, days) VALUES
    ('leave_1', 'org_a', 'emp_used', 'annual', 2);

  -- a product with a stock movement, a product with none
  INSERT INTO ns_catalog_products (id, org_id, name) VALUES
    ('pro_used', 'org_a', 'used'), ('pro_free', 'org_a', 'free');
  INSERT INTO ns_stock_movements (id, org_id, product_id, qty, move_type) VALUES
    ('mv_1', 'org_a', 'pro_used', 1, 'in');

  -- a supplier with an order, a supplier with none
  INSERT INTO ns_business_partners (id, org_id, name) VALUES
    ('par_used', 'org_a', 'used supplier'), ('par_free', 'org_a', 'free supplier');
  INSERT INTO ns_purchase_order_docs (id, org_id, supplier_id, total) VALUES
    ('po_1', 'org_a', 'par_used', 10);

  -- an employee named by a leave, an advance and a payroll line
  INSERT INTO ns_hr_advances (id, org_id, employee_id, amount) VALUES ('adv_1', 'org_a', 'emp_used', 100);
  INSERT INTO ns_hr_payroll_runs (id, org_id, run_month, run_date, total) VALUES ('run_1', 'org_a', '2026-01', '2026-01-31', 0);
  INSERT INTO ns_hr_payroll_lines (id, org_id, run_id, employee_id, name) VALUES ('pl_1', 'org_a', 'run_1', 'emp_used', 'used');

  -- the delete is refused while a child exists
  BEGIN
    DELETE FROM ns_hr_employees WHERE id = 'emp_used';
    RAISE EXCEPTION 'an employee with a leave, an advance and a payroll line was deleted';
  EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN NULL;
  END;
  IF NOT EXISTS (SELECT 1 FROM ns_hr_employees WHERE id = 'emp_used') THEN
    RAISE EXCEPTION 'the refused delete removed the employee anyway';
  END IF;

  BEGIN
    DELETE FROM ns_catalog_products WHERE id = 'pro_used';
    RAISE EXCEPTION 'a product with a stock movement was deleted';
  EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN NULL;
  END;

  BEGIN
    DELETE FROM ns_business_partners WHERE id = 'par_used';
    RAISE EXCEPTION 'a supplier with an order was deleted';
  EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN NULL;
  END;

  -- a child in one company cannot name a parent in another
  BEGIN
    INSERT INTO ns_hr_leaves (id, org_id, employee_id, leave_type, days)
    VALUES ('leave_x', 'org_b', 'emp_used', 'annual', 1);
    RAISE EXCEPTION 'a leave in company b was allowed to name company a''s employee';
  EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN NULL;
  END;

  -- a parent with nothing pointing at it still deletes
  DELETE FROM ns_hr_employees WHERE id = 'emp_free';
  IF EXISTS (SELECT 1 FROM ns_hr_employees WHERE id = 'emp_free') THEN
    RAISE EXCEPTION 'a parent with no children could not be deleted';
  END IF;
  DELETE FROM ns_catalog_products WHERE id = 'pro_free';
  IF EXISTS (SELECT 1 FROM ns_catalog_products WHERE id = 'pro_free') THEN
    RAISE EXCEPTION 'a product with no movements could not be deleted';
  END IF;
  DELETE FROM ns_business_partners WHERE id = 'par_free';
  IF EXISTS (SELECT 1 FROM ns_business_partners WHERE id = 'par_free') THEN
    RAISE EXCEPTION 'a supplier with no orders could not be deleted';
  END IF;
END $$;
SQL

psql -q -c "drop database if exists $DB"
echo "parent-references: OK — a parent with children is refused, a parent without them deletes, and a child cannot name another company's parent"
