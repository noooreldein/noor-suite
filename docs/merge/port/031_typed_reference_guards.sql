-- The same tie, on the tables the app writes now.
--
-- 028 and 029 guard the JSONB collection rows: an id inside `data` that names a
-- row of another company is refused. That was the right hole to close, but the
-- app no longer writes most of those rows. Employees, advances, leaves, work
-- orders and stock movements now write to their typed tables (see the ported
-- write map), and those tables carry the reference as a bare text column with no
-- tie at all. So the guards would be green while the real write path walked past
-- them, which is worse than no guard: it reads like protection.
--
-- This file ties the typed columns to the same rule: the referenced row must
-- exist in the same company. A foreign key cannot express it where the parent is
-- keyed by id alone and the child keeps a text id, so it is a trigger, with the
-- same error code (23503) the JSONB guards use.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_typed_ref_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pair text;
  col_name text;
  target text;
  v_ref text;
  found int;
BEGIN
  FOREACH pair IN ARRAY string_to_array(array_to_string(TG_ARGV, ','), ',') LOOP
    col_name := split_part(pair, ':', 1);
    target := split_part(pair, ':', 2);
    EXECUTE format('SELECT ($1).%I::text', col_name) INTO v_ref USING NEW;
    IF v_ref IS NULL OR v_ref = '' THEN
      CONTINUE;
    END IF;
    EXECUTE format('SELECT 1 FROM public.%I WHERE id::text = $1 AND org_id = $2', target)
      INTO found USING v_ref, NEW.org_id;
    IF found IS NULL THEN
      RAISE EXCEPTION '%: %.% names % % which is not a row of this company',
        TG_NAME, TG_TABLE_NAME, col_name, target, v_ref
        USING ERRCODE = '23503',
              HINT = format('Create the %s row in this company first, or clear %s on this row.', target, col_name);
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

DO $$
DECLARE
  spec record;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('ns_hr_leaves',        'employee_id:ns_hr_employees'),
      ('ns_hr_advances',      'employee_id:ns_hr_employees'),
      ('ns_stock_movements',  'product_id:ns_products,branch_id:ns_op_branches'),
      ('ns_wo_work_orders',   'customer_id:ns_partners'),
      ('ns_op_shifts',        'branch_id:ns_op_branches')
    ) AS t(tbl, pairs)
  LOOP
    IF to_regclass('public.' || spec.tbl) IS NULL THEN
      CONTINUE;
    END IF;
    -- the column must exist before a trigger can read it
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = spec.tbl
        AND column_name = split_part(spec.pairs, ':', 1)
    ) THEN
      CONTINUE;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', spec.tbl || '_typed_ref_guard', spec.tbl);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.ns_typed_ref_guard(%L)',
      spec.tbl || '_typed_ref_guard', spec.tbl, spec.pairs
    );
  END LOOP;
END $$;

COMMIT;
