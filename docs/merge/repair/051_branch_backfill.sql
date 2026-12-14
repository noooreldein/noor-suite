-- OPT-IN REPAIR — not applied, and not to be applied as things stand.
--
-- Decision on 12 December: leave this as a tool, do not run it. The dry run found
-- 56 company/branch pairs, and every one of them is test or demo data by name
-- (شركة التدفقات, عيادة النور التجريبية, d3, dbg2) — no customer. Backfilling
-- branches for those would be tidying a test artefact. The real defect was that a
-- company created in the app wrote its first branch under an org-prefixed row id
-- while everything else named it 'main'; that is fixed in the client, and a new
-- company now records a sale with a branch on its first try with no backfill.
-- This file stays for the day a real company turns up with the same shape.
--
-- This file is not in docs/merge/port/, so deploy/migrate.sh never picks it up and
-- schema-drift never applies it. It creates no rows when it is loaded: it only
-- defines a function. Nothing happens until a person runs the function.
--
-- Why it exists: some companies have stock, stock movements and invoices keyed to
-- a branch id that has no branch row at all — not in ns_op_branches, where the app
-- keeps branches, and not in the ns_branches archive. Those companies cannot
-- record a sale that names a branch, because the branch reference is refused.
-- Creating the branch row asserts that the company has a branch, which is true of
-- its own data but is still a statement about someone's business, so it is a
-- decision for the owner, not a migration.
--
-- How to run it, dry first:
--   psql -d <database> -f docs/merge/repair/051_branch_backfill.sql
--   psql -d <database> -c "SELECT * FROM public.ns_repair_missing_branch(false);"
--   psql -d <database> -c "SELECT * FROM public.ns_repair_missing_branch(true);"
--
-- What it does, per company and branch key that has data but no branch row:
--   * reports the key, how many stock rows, movements and invoices point at it,
--     and what it would create (dry run) or what it created (apply);
--   * skips a company that has no row in ns_orgs — there is nothing to attach a
--     branch to;
--   * skips a company that already has branches under other ids, because then the
--     keyed id is not a missing branch, it is a disagreement this repair must not
--     guess about;
--   * does nothing on a second run: the branch exists, so the key is no longer
--     missing.
--
-- It writes only ns_op_branches, one row per company and key, with the owner as
-- the row's user and the same default name the app gives a first branch. It
-- changes no stock, no movement, no invoice.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_repair_missing_branch(p_apply boolean DEFAULT false)
RETURNS TABLE (
  org_id text,
  company text,
  branch_key text,
  stock_rows bigint,
  move_rows bigint,
  invoice_rows bigint,
  action text
)
LANGUAGE plpgsql
AS $function$
DECLARE
  r record;
  v_company text;
  v_owner uuid;
  v_other_branches int;
BEGIN
  FOR r IN
    SELECT x.org_id, x.branch_key
      FROM (
        SELECT s1.org_id, s1.branch_id AS branch_key FROM public.ns_product_stock s1 WHERE s1.branch_id IS NOT NULL
        UNION
        SELECT m1.org_id, m1.branch_id AS branch_key FROM public.ns_stock_movements m1 WHERE m1.branch_id IS NOT NULL
        UNION
        SELECT d1.org_id, d1.branch_id AS branch_key FROM public.ns_invoice_docs d1 WHERE d1.branch_id IS NOT NULL
      ) x
     WHERE NOT EXISTS (
             SELECT 1 FROM public.ns_op_branches b
              WHERE b.org_id = x.org_id AND b.id = x.branch_key)
     ORDER BY x.org_id, x.branch_key
  LOOP
    org_id := r.org_id;
    branch_key := r.branch_key;
    stock_rows := (SELECT count(*) FROM public.ns_product_stock s
                    WHERE s.org_id = r.org_id AND s.branch_id = r.branch_key);
    move_rows := (SELECT count(*) FROM public.ns_stock_movements m
                   WHERE m.org_id = r.org_id AND m.branch_id = r.branch_key);
    invoice_rows := (SELECT count(*) FROM public.ns_invoice_docs d
                      WHERE d.org_id = r.org_id AND d.branch_id = r.branch_key);
    company := NULL;
    SELECT o.name, o.owner_id INTO company, v_owner
      FROM public.ns_orgs o WHERE o.id = r.org_id;
    IF NOT FOUND THEN
      action := 'skipped: no company row';
      RAISE NOTICE 'repair: % % — skipped, no ns_orgs row', org_id, branch_key;
      RETURN NEXT;
      CONTINUE;
    END IF;
    v_other_branches := (SELECT count(*) FROM public.ns_op_branches b WHERE b.org_id = r.org_id);
    IF v_other_branches > 0 THEN
      action := 'skipped: company already has branches under other ids';
      RAISE NOTICE 'repair: % (%) % — skipped, company already has % branch row(s) under other ids',
        org_id, company, branch_key, v_other_branches;
      RETURN NEXT;
      CONTINUE;
    END IF;
    IF p_apply THEN
      INSERT INTO public.ns_op_branches (id, org_id, user_id, name)
      VALUES (r.branch_key, r.org_id, v_owner, 'الفرع الرئيسي')
      ON CONFLICT (org_id, id) DO NOTHING;
      action := 'created';
      RAISE NOTICE 'repair: % (%) % — created, % stock rows, % movements, % invoices',
        org_id, company, branch_key, stock_rows, move_rows, invoice_rows;
    ELSE
      action := 'would create';
      RAISE NOTICE 'repair: % (%) % — would create, % stock rows, % movements, % invoices',
        org_id, company, branch_key, stock_rows, move_rows, invoice_rows;
    END IF;
    RETURN NEXT;
  END LOOP;
END;
$function$;

COMMIT;
