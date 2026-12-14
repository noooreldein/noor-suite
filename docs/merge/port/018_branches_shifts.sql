-- Branches and shifts move to columns. The JSONB tables keep the names
-- ns_branches / ns_shifts, so the ported tables are ns_op_branches / ns_op_shifts.

-- A branch id is only unique inside a company: every seeded company has a
-- branch called 'main'. Keying the ported table by id alone kept 5 of 82 rows,
-- so the key is the company plus the id.
-- no DROP: this file runs on every deploy, and dropping the table would
-- throw away rows that are not in the JSONB. If a key change is ever needed,
-- write it as an ALTER in its own migration.
CREATE TABLE IF NOT EXISTS public.ns_op_branches (
  id         text NOT NULL,
  org_id     text NOT NULL,
  user_id    uuid,
  name       text NOT NULL DEFAULT '',
  address    text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);

CREATE TABLE IF NOT EXISTS public.ns_op_shifts (
  id            text PRIMARY KEY,
  org_id        text NOT NULL,
  user_id       uuid,
  opened_at     timestamptz,
  closed_at     timestamptz,
  opening_cash  numeric(14,2) NOT NULL DEFAULT 0,
  counted_cash  numeric(14,2),
  expected_cash numeric(14,2),
  cash_diff     numeric(14,2),
  sales_count   int,
  sales_total   numeric(14,2),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ns_op_branches_org_idx ON public.ns_op_branches (org_id, name);
CREATE INDEX IF NOT EXISTS ns_op_shifts_org_idx ON public.ns_op_shifts (org_id, opened_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ns_op_branches','ns_op_shifts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (org_id IN (SELECT public.ns_my_orgs()))', t || '_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_write', t);
    EXECUTE format($f$CREATE POLICY %I ON public.%I FOR ALL
      USING (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant'])))
      WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner','manager','accountant'])))$f$, t || '_write', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.ns_op_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := COALESCE(p_data->>'id','');
BEGIN
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  IF p_which = 'branches' THEN
    INSERT INTO public.ns_op_branches (id, org_id, user_id, name, address, created_at, updated_at)
    VALUES (v_id, p_org, p_user, COALESCE(p_data->>'name',''), NULLIF(p_data->>'address',''), COALESCE(p_created, now()), now())
    ON CONFLICT (org_id, id) DO UPDATE SET name = EXCLUDED.name, address = EXCLUDED.address, updated_at = now();
  ELSIF p_which = 'shifts' THEN
    INSERT INTO public.ns_op_shifts (id, org_id, user_id, opened_at, closed_at, opening_cash, counted_cash,
        expected_cash, cash_diff, sales_count, sales_total, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'openedAt','')::timestamptz, NULLIF(p_data->>'closedAt','')::timestamptz,
        COALESCE(NULLIF(p_data->>'openingCash','')::numeric,0), NULLIF(p_data->>'countedCash','')::numeric,
        NULLIF(p_data->>'expectedCash','')::numeric, NULLIF(p_data->>'diff','')::numeric,
        NULLIF(p_data->>'salesCount','')::int, NULLIF(p_data->>'salesTotal','')::numeric,
        COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET opened_at = EXCLUDED.opened_at, closed_at = EXCLUDED.closed_at,
      opening_cash = EXCLUDED.opening_cash, counted_cash = EXCLUDED.counted_cash, expected_cash = EXCLUDED.expected_cash,
      cash_diff = EXCLUDED.cash_diff, sales_count = EXCLUDED.sales_count, sales_total = EXCLUDED.sales_total, updated_at = now();
  END IF;
END; $$;

CREATE OR REPLACE FUNCTION public.ns_op_row_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.ns_op_sync(TG_ARGV[0], NEW.org_id, NEW.user_id, NEW.data, NEW.created_at); RETURN NEW; END; $$;
CREATE OR REPLACE FUNCTION public.ns_op_row_unsync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_ARGV[0] = 'branches' THEN DELETE FROM public.ns_op_branches WHERE org_id = OLD.org_id AND id = COALESCE(OLD.data->>'id', OLD.id);
  ELSIF TG_ARGV[0] = 'shifts' THEN DELETE FROM public.ns_op_shifts WHERE id = COALESCE(OLD.data->>'id', OLD.id);
  END IF;
  RETURN OLD; END; $$;

DROP TRIGGER IF EXISTS ns_branches_op_sync_trg ON public.ns_branches;
CREATE TRIGGER ns_branches_op_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_branches FOR EACH ROW EXECUTE FUNCTION public.ns_op_row_sync('branches');
DROP TRIGGER IF EXISTS ns_branches_op_unsync_trg ON public.ns_branches;
CREATE TRIGGER ns_branches_op_unsync_trg AFTER DELETE ON public.ns_branches FOR EACH ROW EXECUTE FUNCTION public.ns_op_row_unsync('branches');
DROP TRIGGER IF EXISTS ns_shifts_op_sync_trg ON public.ns_shifts;
CREATE TRIGGER ns_shifts_op_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_shifts FOR EACH ROW EXECUTE FUNCTION public.ns_op_row_sync('shifts');
DROP TRIGGER IF EXISTS ns_shifts_op_unsync_trg ON public.ns_shifts;
CREATE TRIGGER ns_shifts_op_unsync_trg AFTER DELETE ON public.ns_shifts FOR EACH ROW EXECUTE FUNCTION public.ns_op_row_unsync('shifts');

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT org_id, user_id, data, created_at FROM public.ns_branches WHERE data ? 'id' LOOP
    PERFORM public.ns_op_sync('branches', r.org_id, r.user_id, r.data, r.created_at);
  END LOOP;
  FOR r IN SELECT org_id, user_id, data, created_at FROM public.ns_shifts WHERE data ? 'id' LOOP
    PERFORM public.ns_op_sync('shifts', r.org_id, r.user_id, r.data, r.created_at);
  END LOOP;
END $$;
