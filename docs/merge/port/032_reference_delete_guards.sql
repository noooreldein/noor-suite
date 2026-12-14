-- The other half of the reference tie: the delete side.
--
-- 028, 029 and 031 stop a row from naming a row that is not there. None of them
-- stop the parent from being deleted out from under its children, because a
-- trigger on INSERT OR UPDATE never sees a DELETE on the parent table. So an
-- employee with three leave requests can be deleted today, and the leave rows
-- keep pointing at nothing. A customer finds that weeks later, in a report that
-- will not add up.
--
-- Why a trigger and not a foreign key: the reference lives in a JSONB `data`
-- field on the legacy tables, and on the typed tables the child keeps a text id
-- while the parent is keyed by id alone, so a composite key needs a unique index
-- on every parent. A trigger works for both, and — the point of this file — it
-- can say why in a sentence a person can act on, which a foreign key cannot.
--
-- Idempotent: every trigger is dropped and recreated.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_ref_delete_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pair text;
  spec text;
  child text;
  col text;
  json_key text;
  n bigint;
  blockers text[] := '{}';
BEGIN
  FOREACH pair IN ARRAY TG_ARGV LOOP
    -- "child_table:column" for a typed column,
    -- "child_table:data.key" for a reference inside a JSONB row
    child := split_part(pair, ':', 1);
    spec := split_part(pair, ':', 2);
    IF child = '' OR spec = '' THEN
      CONTINUE;
    END IF;
    IF to_regclass('public.' || child) IS NULL THEN
      CONTINUE;
    END IF;

    IF spec LIKE 'data.%' THEN
      json_key := substr(spec, 6);
      EXECUTE format('SELECT count(*) FROM public.%I WHERE org_id = $1 AND data ->> %L = $2', child)
        INTO n USING OLD.org_id, json_key, OLD.id;
    ELSE
      col := spec;
      EXECUTE format('SELECT count(*) FROM public.%I WHERE org_id = $1 AND %I::text = $2', child, col)
        INTO n USING OLD.org_id, OLD.id;
    END IF;

    IF n > 0 THEN
      blockers := blockers || format('%s row(s) in %s', n, child);
    END IF;
  END LOOP;

  IF array_length(blockers, 1) > 0 THEN
    RAISE EXCEPTION 'cannot delete % % in %: % still point at it',
      TG_TABLE_NAME, OLD.id, OLD.org_id, array_to_string(blockers, ', ')
      USING ERRCODE = 'foreign_key_violation',
            HINT = 'Remove or re-point those rows first, or keep this row.';
  END IF;
  RETURN OLD;
END $$;

DO $$
DECLARE
  spec record;
  args text;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      -- staff: leaves, advances and payroll lines name the employee
      ('ns_hr_employees', ARRAY['ns_hr_leaves:employee_id',
                                'ns_hr_advances:employee_id',
                                'ns_hr_payroll_lines:employee_id']),
      -- a product that has moved through stock cannot be removed from under it
      ('ns_products',     ARRAY['ns_stock_movements:product_id']),
      -- a partner a work order is for
      ('ns_partners',     ARRAY['ns_wo_work_orders:customer_id']),
      -- a branch that holds movements
      ('ns_op_branches',  ARRAY['ns_stock_movements:branch_id'])
    ) AS t(tbl, children)
  LOOP
    IF to_regclass('public.' || spec.tbl) IS NULL THEN
      CONTINUE;
    END IF;
    -- one argument per pair: a single array literal would arrive as TG_ARGV[0]
    -- holding "{a:b,c:d}", and every pair would then be skipped as unknown
    SELECT string_agg(quote_literal(c), ', ') INTO args FROM unnest(spec.children) c;
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', spec.tbl || '_delete_guard', spec.tbl);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.ns_ref_delete_guard(%s)',
      spec.tbl || '_delete_guard', spec.tbl, args
    );
  END LOOP;
END $$;

COMMIT;
