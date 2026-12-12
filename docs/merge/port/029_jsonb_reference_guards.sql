-- The rest of the JSONB reference ties.
--
-- 028 closed the employee hole on the three HR collections. The same shape exists
-- everywhere a JSONB row names another row through an id inside `data`: RLS
-- guards the row's org, and the id inside the JSON is just a string, so a row in
-- one company can name a row in another, or a row that never existed.
--
-- This file ties every reference the app actually writes. The mapping lives on
-- the trigger (TG_ARGV), so one function serves all of them and adding a table
-- later is one CREATE TRIGGER, not a new function.
--
-- Why these are CONSTRAINT triggers, deferred to COMMIT: the app writes a sale as
-- one operation (ns_apply_op) that may insert the product and the stock move in
-- the same transaction. A BEFORE trigger would refuse the move because the
-- product is not visible yet; a deferred constraint trigger runs at commit, when
-- every row of the transaction exists. Each PostgREST request is one transaction,
-- so this is exactly the right moment.
--
-- What is NOT tied, on purpose:
--   ns_journals.ref, ns_files.ref  — polymorphic pointers ("some document"), no
--                                    single target table to check against.
--   ns_products.data->branchStock  — a map keyed by branch id, not a column; the
--                                    keys are checked by the app when it writes a
--                                    branch, and a stale key is harmless.
--   ns_tasks.assignee              — a person's name, not a row id.
--
-- Idempotent: every trigger is dropped and recreated.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_jsonb_ref_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pair text;
  key_name text;
  target text;
  v_ref text;
  found int;
BEGIN
  -- one trigger may carry several pairs: flatten them all first
  FOREACH pair IN ARRAY string_to_array(array_to_string(TG_ARGV, ','), ',') LOOP
    key_name := split_part(pair, ':', 1);
    target := split_part(pair, ':', 2);
    IF NEW.data IS NULL OR NOT (NEW.data ? key_name) THEN
      CONTINUE;
    END IF;
    v_ref := nullif(NEW.data ->> key_name, '');
    IF v_ref IS NULL THEN
      CONTINUE;
    END IF;
    -- the referenced row must exist in the same company
    EXECUTE format('SELECT 1 FROM public.%I WHERE id = $1 AND org_id = $2', target)
      INTO found USING v_ref, NEW.org_id;
    IF found IS NULL THEN
      RAISE EXCEPTION '%: %.% names % % which is not a row of this company', TG_NAME, TG_TABLE_NAME, key_name, target, v_ref
        USING ERRCODE = '23503',
              HINT = format('Create the %s row in this company first, or clear %s on this row.', target, key_name);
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
      ('ns_invoices',        'partnerId:ns_partners,branchId:ns_branches,shiftId:ns_shifts'),
      ('ns_stock_moves',     'productId:ns_products,branchId:ns_branches'),
      ('ns_purchase_orders', 'partnerId:ns_partners,branchId:ns_branches'),
      ('ns_work_orders',     'partnerId:ns_partners,invoiceId:ns_invoices'),
      ('ns_leads',           'partnerId:ns_partners'),
      ('ns_reminders',       'invoiceId:ns_invoices'),
      ('ns_shifts',          'branchId:ns_branches')
    ) AS t(tbl, pairs)
  LOOP
    IF to_regclass('public.' || spec.tbl) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', spec.tbl || '_ref_guard', spec.tbl);
    EXECUTE format(
      'CREATE CONSTRAINT TRIGGER %I AFTER INSERT OR UPDATE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ns_jsonb_ref_guard(%L)',
      spec.tbl || '_ref_guard', spec.tbl, spec.pairs
    );
  END LOOP;
END $$;

COMMIT;
