#!/bin/sh
# Does the purchase order function actually refuse the wrong orders?
#
#   PGHOST=... PGUSER=... sh tests/sql/purchase-order-function.sh
#
# function-guards.sh only proves a function checks membership. It says nothing
# about whether the checks do what they claim. This calls the function for real,
# as an authenticated owner, and reads the database back: every refusal has to
# come back as the refusal it should be, a good order has to land in the doc and
# line tables with a total equal to its lines, and a delete has to reach the
# table the screen reads.
set -eu

. "$(dirname "$0")/_preflight.sh"
DB=po_guard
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

# Two companies: the caller owns the first, and the second owns a product and an
# order the caller must not be able to reach through the first.
$PSQL <<'SQL' >/dev/null
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-000000000001', 'buyer@test.local'),
  ('00000000-0000-4000-8000-000000000002', 'other@test.local');
INSERT INTO ns_orgs (id, name, owner_id) VALUES
  ('org_t1', 'company one', '00000000-0000-4000-8000-000000000001'),
  ('org_t2', 'company two', '00000000-0000-4000-8000-000000000002');
INSERT INTO ns_members (id, org_id, user_id, role) VALUES
  ('mem_t1', 'org_t1', '00000000-0000-4000-8000-000000000001', 'owner');
INSERT INTO ns_catalog_products (id, org_id, name, cost, price) VALUES
  ('pro_t1', 'org_t1', 'probe', 1, 2),
  ('pro_t2', 'org_t2', 'other company product', 1, 2);
INSERT INTO ns_purchase_orders (id, user_id, org_id, data) VALUES
  ('po_foreign', '00000000-0000-4000-8000-000000000002', 'org_t2', '{"id":"po_foreign"}'::jsonb);
SQL

$PSQL <<'SQL'
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
DO $$
DECLARE r jsonb;
BEGIN
  -- a total that is not the total of the lines
  r := ns_purchase_order_upsert(jsonb_build_object('id','po_t1','status','ordered','total',999,
        'items', jsonb_build_array(jsonb_build_object('name','x','qty',2,'cost',10))), 'org_t1');
  IF r->>'error' IS DISTINCT FROM 'total_mismatch' THEN
    RAISE EXCEPTION 'a wrong total was not refused: %', r;
  END IF;

  -- a line with no quantity
  r := ns_purchase_order_upsert(jsonb_build_object('id','po_t2','status','draft',
        'items', jsonb_build_array(jsonb_build_object('name','x','qty',0,'cost',10))), 'org_t1');
  IF r->>'error' IS DISTINCT FROM 'line_qty_not_positive' THEN
    RAISE EXCEPTION 'a zero-quantity line was not refused: %', r;
  END IF;

  -- a line naming another company's product
  r := ns_purchase_order_upsert(jsonb_build_object('id','po_t3','status','draft',
        'items', jsonb_build_array(jsonb_build_object('productId','pro_t2','name','x','qty',1,'cost',5))), 'org_t1');
  IF r->>'error' IS DISTINCT FROM 'unknown_product' THEN
    RAISE EXCEPTION 'another company''s product was not refused: %', r;
  END IF;

  -- an id that belongs to another company
  r := ns_purchase_order_upsert(jsonb_build_object('id','po_foreign','status','draft',
        'items', jsonb_build_array(jsonb_build_object('name','x','qty',1,'cost',5))), 'org_t1');
  IF r->>'error' IS DISTINCT FROM 'id_belongs_to_another_company' THEN
    RAISE EXCEPTION 'another company''s order id was not refused: %', r;
  END IF;

  -- an order that says it went to the supplier with nothing on it
  r := ns_purchase_order_upsert(jsonb_build_object('id','po_t4','status','ordered','items','[]'::jsonb), 'org_t1');
  IF r->>'error' IS DISTINCT FROM 'no_lines' THEN
    RAISE EXCEPTION 'an empty placed order was not refused: %', r;
  END IF;

  -- a company the caller does not belong to
  r := ns_purchase_order_upsert(jsonb_build_object('id','po_t5','status','draft',
        'items', jsonb_build_array(jsonb_build_object('name','x','qty',1,'cost',5))), 'org_t2');
  IF r->>'error' IS DISTINCT FROM 'not_allowed' THEN
    RAISE EXCEPTION 'a company the caller does not belong to was not refused: %', r;
  END IF;

  -- the order that should be kept: 3 x 12.50 + 1 x 40.00 = 77.50
  r := ns_purchase_order_upsert(jsonb_build_object('id','po_t_ok','status','ordered','number','PO-TEST',
        'date','2026-01-05','expectedDate','2026-01-12','total',77.50,
        'items', jsonb_build_array(
          jsonb_build_object('productId','pro_t1','name','probe a','qty',3,'cost',12.50),
          jsonb_build_object('name','probe b','qty',1,'cost',40))), 'org_t1');
  IF (r->>'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'a good order was refused: %', r;
  END IF;

  -- and it has to be there, as the screen reads it
  IF (SELECT total FROM ns_purchase_order_docs WHERE id = 'po_t_ok') IS DISTINCT FROM 77.50 THEN
    RAISE EXCEPTION 'the doc row is missing or carries the wrong total: %',
      (SELECT to_jsonb(d) FROM ns_purchase_order_docs d WHERE d.id = 'po_t_ok');
  END IF;
  IF (SELECT count(*) FROM ns_purchase_order_lines WHERE order_id = 'po_t_ok') <> 2 THEN
    RAISE EXCEPTION 'the lines did not land: %',
      (SELECT count(*) FROM ns_purchase_order_lines WHERE order_id = 'po_t_ok');
  END IF;
  IF (SELECT sum(line_total) FROM ns_purchase_order_lines WHERE order_id = 'po_t_ok') IS DISTINCT FROM 77.50 THEN
    RAISE EXCEPTION 'the lines do not add up to the total: %',
      (SELECT sum(line_total) FROM ns_purchase_order_lines WHERE order_id = 'po_t_ok');
  END IF;

  -- a delete has to reach the table the screen reads, or a deleted order stays on it
  DELETE FROM ns_purchase_orders WHERE id = 'po_t_ok';
  IF EXISTS (SELECT 1 FROM ns_purchase_order_docs WHERE id = 'po_t_ok') THEN
    RAISE EXCEPTION 'a deleted order is still on the list: the delete did not reach the doc row';
  END IF;
  IF EXISTS (SELECT 1 FROM ns_purchase_order_lines WHERE order_id = 'po_t_ok') THEN
    RAISE EXCEPTION 'a deleted order left its lines behind';
  END IF;

  -- and nothing above may have written a row the refusals were supposed to stop
  IF EXISTS (SELECT 1 FROM ns_purchase_orders WHERE id IN ('po_t1','po_t2','po_t3','po_t4','po_t5')) THEN
    RAISE EXCEPTION 'a refused order was written anyway';
  END IF;
END $$;
ROLLBACK;
SQL

psql -q -c "drop database if exists $DB"
echo "purchase-order-function: OK — six refusals, one good order whose doc and lines agree, and a delete that reaches the screen"
