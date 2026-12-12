-- A journal must balance, and the function that writes it must say so.
--
-- ns_journal_upsert already writes the entry and its lines in one transaction and
-- refuses a caller who is not an owner, manager or accountant. What it did not do
-- is check that the lines add up: an unbalanced entry was accepted and sat in the
-- trial balance as a difference nobody could explain.
--
-- This replaces the function with the same body plus that check. Two lines
-- minimum, debits equal to credits within half a piastre. Everything else — the
-- cross-company refusal, the two line shapes the backfill accepts, the delete and
-- reinsert of the lines — is unchanged.

BEGIN;

CREATE OR REPLACE FUNCTION public.ns_journal_save(p_e jsonb, p_user uuid, p_org text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ns_journal_entries WHERE id = p_e->>'id' AND org_id <> p_org) THEN
    RAISE EXCEPTION 'journal entry % belongs to another company', p_e->>'id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- a journal that does not balance is not a journal, it is a wrong number in
  -- the books: refuse it here, in the same transaction, rather than let the trial
  -- balance carry the difference until someone notices a quarter later
  DECLARE
    v_debit numeric := 0;
    v_credit numeric := 0;
    v_lines integer := 0;
  BEGIN
    SELECT COALESCE(sum(COALESCE((l.line->>'debit')::numeric, (l.line->>'d')::numeric, 0)), 0),
           COALESCE(sum(COALESCE((l.line->>'credit')::numeric, (l.line->>'c')::numeric, 0)), 0),
           count(*)
      INTO v_debit, v_credit, v_lines
      FROM jsonb_array_elements(COALESCE(p_e->'lines', '[]'::jsonb)) AS l(line);

    IF v_lines < 2 THEN
      RAISE EXCEPTION 'journal % needs at least two lines', p_e->>'id' USING ERRCODE = 'check_violation';
    END IF;
    IF abs(v_debit - v_credit) > 0.005 THEN
      RAISE EXCEPTION 'journal % does not balance: debit % credit %', p_e->>'id', v_debit, v_credit
        USING ERRCODE = 'check_violation';
    END IF;
  END;

  INSERT INTO public.ns_journal_entries (id, org_id, user_id, entry_date, note, source, ref, created_at, updated_at)
  VALUES (p_e->>'id', p_org, p_user, NULLIF(p_e->>'date', '')::date, p_e->>'note', p_e->>'source',
          NULLIF(p_e->>'ref', ''), COALESCE(NULLIF(p_e->>'createdAt', '')::timestamptz, now()), now())
  ON CONFLICT (id) DO UPDATE SET
    entry_date = EXCLUDED.entry_date, note = EXCLUDED.note, source = EXCLUDED.source,
    ref = EXCLUDED.ref, updated_at = now();

  DELETE FROM public.ns_journal_lines WHERE entry_id = p_e->>'id';
  -- the same two shapes the backfill accepts: {code, debit, credit} and the
  -- older {a, d, c} that names its account by an alias
  INSERT INTO public.ns_journal_lines (org_id, entry_id, position, code, debit, credit)
  SELECT p_org, p_e->>'id', (l.ord - 1),
         COALESCE(NULLIF(l.line->>'code', ''),
                  CASE l.line->>'a'
                    WHEN 'cash' THEN '1101'
                    WHEN 'bank' THEN '1102'
                    WHEN 'inventory' THEN '1103'
                    WHEN 'receivable' THEN '1104'
                    WHEN 'payable' THEN '2101'
                    WHEN 'vat' THEN '2102'
                    WHEN 'capital' THEN '3101'
                    WHEN 'revenue' THEN '4101'
                    WHEN 'sales' THEN '4101'
                    WHEN 'cogs' THEN '5101'
                    WHEN 'purchases' THEN '1103'
                    WHEN 'salaries' THEN '5201'
                    WHEN 'rent' THEN '5202'
                    WHEN 'utilities' THEN '5203'
                    ELSE '5204' END),
         COALESCE((l.line->>'debit')::numeric, (l.line->>'d')::numeric, 0),
         COALESCE((l.line->>'credit')::numeric, (l.line->>'c')::numeric, 0)
  FROM jsonb_array_elements(COALESCE(p_e->'lines', '[]'::jsonb)) WITH ORDINALITY AS l(line, ord);
END;
$function$;

-- no grant here on purpose: the app reaches this through ns_journal_upsert,
-- which checks membership. Granting the inner function would put a
-- company-parameter function on the API with no check of its own — the exact
-- shape the function-guard test exists to catch (it caught this).

COMMIT;
