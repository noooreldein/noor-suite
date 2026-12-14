-- ---------------------------------------------------------------------------
-- 010 — the journal out of JSONB: header plus lines
--
-- The journal is the table every report reads, so the move is deliberately the
-- same shape as the invoice: a header row, a lines table, one save function that
-- writes both, and the report functions pointed at the new tables.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ns_journal_entries (
  id         text PRIMARY KEY,
  org_id     text NOT NULL,
  user_id    uuid,
  entry_date date,
  note       text,
  source     text,
  ref        text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ns_journal_entries_org_date_idx ON public.ns_journal_entries (org_id, entry_date DESC);
CREATE INDEX IF NOT EXISTS ns_journal_entries_ref_idx ON public.ns_journal_entries (org_id, ref);

CREATE TABLE IF NOT EXISTS public.ns_journal_lines (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id    text NOT NULL,
  entry_id  text NOT NULL REFERENCES public.ns_journal_entries(id) ON DELETE CASCADE,
  position  integer NOT NULL DEFAULT 0,
  code      text NOT NULL,
  debit     numeric(14,2) NOT NULL DEFAULT 0,
  credit    numeric(14,2) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ns_journal_lines_entry_idx ON public.ns_journal_lines (entry_id, position);
CREATE INDEX IF NOT EXISTS ns_journal_lines_org_code_idx ON public.ns_journal_lines (org_id, code);

ALTER TABLE public.ns_journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_journal_entries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_journal_entries_read ON public.ns_journal_entries;
CREATE POLICY ns_journal_entries_read ON public.ns_journal_entries FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_journal_entries_write ON public.ns_journal_entries;
CREATE POLICY ns_journal_entries_write ON public.ns_journal_entries FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant'])));

ALTER TABLE public.ns_journal_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ns_journal_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ns_journal_lines_read ON public.ns_journal_lines;
CREATE POLICY ns_journal_lines_read ON public.ns_journal_lines FOR SELECT
  USING (org_id IN (SELECT public.ns_my_orgs()));
DROP POLICY IF EXISTS ns_journal_lines_write ON public.ns_journal_lines;
CREATE POLICY ns_journal_lines_write ON public.ns_journal_lines FOR ALL
  USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant'])))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant'])));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_journal_entries TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ns_journal_lines TO authenticated;

-- ---- backfill (idempotent) -------------------------------------------------
INSERT INTO public.ns_journal_entries (id, org_id, user_id, entry_date, note, source, ref, created_at, updated_at)
SELECT j.id, j.org_id, j.user_id, NULLIF(j.data->>'date', '')::date,
       j.data->>'note', j.data->>'source', NULLIF(j.data->>'ref', ''),
       COALESCE(j.created_at, now()), COALESCE(j.updated_at, j.created_at, now())
FROM public.ns_journals j
WHERE j.data ? 'id'
ON CONFLICT (id) DO NOTHING;

-- 264 lines come from the pre-chart ledger and name their account by an alias
-- (cash, cogs, inventory, payable, revenue) with d/c for debit/credit. The same
-- mapping the app's own legacy migration uses is applied here, so the old
-- entries stay in the ledger with real codes instead of being dropped.
INSERT INTO public.ns_journal_lines (org_id, entry_id, position, code, debit, credit)
SELECT j.org_id, j.id, (l.ord - 1),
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
FROM public.ns_journals j,
     jsonb_array_elements(COALESCE(j.data->'lines', '[]'::jsonb)) WITH ORDINALITY AS l(line, ord)
WHERE NOT EXISTS (SELECT 1 FROM public.ns_journal_lines x WHERE x.entry_id = j.id);

-- ---- one write path --------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ns_journal_save(p_e jsonb, p_user uuid, p_org text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ns_journal_entries WHERE id = p_e->>'id' AND org_id <> p_org) THEN
    RAISE EXCEPTION 'journal entry % belongs to another company', p_e->>'id' USING ERRCODE = 'insufficient_privilege';
  END IF;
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
$$;
REVOKE ALL ON FUNCTION public.ns_journal_save(jsonb, uuid, text) FROM PUBLIC, anon;

CREATE OR REPLACE FUNCTION public.ns_journal_upsert(p_e jsonb, p_org text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_user uuid := auth.uid(); v_role text;
BEGIN
  IF v_user IS NULL THEN RETURN jsonb_build_object('ok', false, 'code', 'unauthenticated'); END IF;
  SELECT m.role INTO v_role FROM public.ns_members m WHERE m.org_id = p_org AND m.user_id = v_user;
  IF v_role IS NULL OR v_role NOT IN ('owner','manager','accountant') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'forbidden');
  END IF;
  PERFORM public.ns_journal_save(p_e, v_user, p_org);
  RETURN jsonb_build_object('ok', true, 'id', p_e->>'id');
END;
$$;
REVOKE ALL ON FUNCTION public.ns_journal_upsert(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_journal_upsert(jsonb, text) TO authenticated;

-- ---- the reports read the new tables --------------------------------------
CREATE OR REPLACE FUNCTION public.ns_trial_balance(p_from date DEFAULT NULL, p_to date DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH entries AS (
    SELECT e.id FROM public.ns_journal_entries e
    WHERE e.org_id IN (SELECT public.ns_my_orgs())
      AND (p_from IS NULL OR e.entry_date >= p_from)
      AND (p_to IS NULL OR e.entry_date <= p_to)
  ), lines AS (
    SELECT l.code, l.debit, l.credit
    FROM public.ns_journal_lines l
    WHERE l.entry_id IN (SELECT id FROM entries)
  ), per_acct AS (
    SELECT code, SUM(debit) AS debit, SUM(credit) AS credit FROM lines GROUP BY code
  )
  SELECT jsonb_build_object(
    'rows', COALESCE(jsonb_agg(jsonb_build_object(
      'code', code, 'debit', debit, 'credit', credit, 'balance', debit - credit) ORDER BY code), '[]'::jsonb),
    'debit', COALESCE(SUM(debit),0), 'credit', COALESCE(SUM(credit),0),
    'difference', COALESCE(SUM(debit) - SUM(credit), 0),
    'entries', (SELECT count(*) FROM entries)
  ) FROM per_acct;
$$;
REVOKE ALL ON FUNCTION public.ns_trial_balance(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_trial_balance(date, date) TO authenticated;

CREATE OR REPLACE FUNCTION public.ns_journal_page(p_offset integer DEFAULT 0, p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH j AS (
    SELECT e.id, e.org_id, e.entry_date, e.note, e.source, e.ref, e.created_at
    FROM public.ns_journal_entries e
    WHERE e.org_id IN (SELECT public.ns_my_orgs())
    ORDER BY e.entry_date DESC NULLS LAST, e.created_at DESC
    LIMIT greatest(p_limit, 1) OFFSET greatest(p_offset, 0)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM public.ns_journal_entries WHERE org_id IN (SELECT public.ns_my_orgs())),
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', j.id, 'org_id', j.org_id,
        'data', jsonb_build_object('id', j.id, 'date', to_char(j.entry_date, 'YYYY-MM-DD'),
                 'note', j.note, 'source', j.source, 'ref', j.ref,
                 'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', l.code, 'debit', l.debit, 'credit', l.credit) ORDER BY l.position)
                                    FROM public.ns_journal_lines l WHERE l.entry_id = j.id), '[]'::jsonb)))
      ORDER BY j.entry_date DESC NULLS LAST, j.created_at DESC) FROM j), '[]'::jsonb)
  );
$$;
REVOKE ALL ON FUNCTION public.ns_journal_page(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ns_journal_page(integer, integer) TO authenticated;
