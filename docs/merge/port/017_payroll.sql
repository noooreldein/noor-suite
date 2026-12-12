-- Payroll runs: the header and its lines move out of the JSONB blob.
-- A run is one document plus its lines, the same shape as an invoice, so the
-- lines get their own table and the header keeps the totals the run was paid on.

CREATE TABLE IF NOT EXISTS public.ns_hr_payroll_runs (
  id               text PRIMARY KEY,
  org_id           text NOT NULL,
  user_id          uuid,
  run_month        text,
  run_date         date,
  gross            numeric(14,2),
  total            numeric(14,2) NOT NULL DEFAULT 0,
  advances         numeric(14,2),
  status           text,
  journal_account  text,
  paid_from        text,
  cancelled_at     timestamptz,
  cancelled_by     text,
  reversal_ref     text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ns_hr_payroll_lines (
  id          text PRIMARY KEY,
  run_id      text NOT NULL REFERENCES public.ns_hr_payroll_runs(id) ON DELETE CASCADE,
  org_id      text NOT NULL,
  employee_id text,
  name        text,
  salary      numeric(14,2),
  allowances  numeric(14,2),
  deductions  numeric(14,2),
  gross       numeric(14,2),
  net         numeric(14,2) NOT NULL DEFAULT 0,
  advance     numeric(14,2),
  unpaid      numeric(14,2),
  position    int NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS ns_hr_payroll_runs_org_idx ON public.ns_hr_payroll_runs (org_id, run_date);
CREATE INDEX IF NOT EXISTS ns_hr_payroll_lines_run_idx ON public.ns_hr_payroll_lines (run_id, position);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ns_hr_payroll_runs','ns_hr_payroll_lines'] LOOP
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

-- One function writes a run and its lines from the JSONB, so the backfill and
-- the trigger cannot disagree about how a line is shaped.
CREATE OR REPLACE FUNCTION public.ns_hr_payroll_sync(p_org text, p_user uuid, p_data jsonb, p_created timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := COALESCE(p_data->>'id',''); v_pos int := 0; l jsonb;
BEGIN
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  INSERT INTO public.ns_hr_payroll_runs (id, org_id, user_id, run_month, run_date, gross, total, advances, status,
      journal_account, paid_from, cancelled_at, cancelled_by, reversal_ref, created_at, updated_at)
  VALUES (v_id, p_org, p_user, NULLIF(p_data->>'month',''), NULLIF(p_data->>'date','')::date,
      NULLIF(p_data->>'gross','')::numeric, COALESCE(NULLIF(p_data->>'total','')::numeric,0),
      NULLIF(p_data->>'advances','')::numeric, NULLIF(p_data->>'status',''),
      NULLIF(p_data->>'journalAccount',''), NULLIF(p_data->>'paidFrom',''),
      NULLIF(p_data->>'cancelledAt','')::timestamptz, NULLIF(p_data->>'cancelledBy',''), NULLIF(p_data->>'reversalRef',''),
      COALESCE(p_created, now()), now())
  ON CONFLICT (id) DO UPDATE SET run_month = EXCLUDED.run_month, run_date = EXCLUDED.run_date, gross = EXCLUDED.gross,
    total = EXCLUDED.total, advances = EXCLUDED.advances, status = EXCLUDED.status,
    journal_account = EXCLUDED.journal_account, paid_from = EXCLUDED.paid_from, cancelled_at = EXCLUDED.cancelled_at,
    cancelled_by = EXCLUDED.cancelled_by, reversal_ref = EXCLUDED.reversal_ref, updated_at = now();

  DELETE FROM public.ns_hr_payroll_lines WHERE run_id = v_id;
  FOR l IN SELECT * FROM jsonb_array_elements(COALESCE(p_data->'lines','[]'::jsonb)) LOOP
    INSERT INTO public.ns_hr_payroll_lines (id, run_id, org_id, employee_id, name, salary, allowances, deductions,
        gross, net, advance, unpaid, position)
    VALUES (v_id || ':' || v_pos, v_id, p_org, NULLIF(l->>'employeeId',''), NULLIF(l->>'name',''),
        NULLIF(l->>'salary','')::numeric, NULLIF(l->>'allowances','')::numeric, NULLIF(l->>'deductions','')::numeric,
        NULLIF(l->>'gross','')::numeric, COALESCE(NULLIF(l->>'net','')::numeric,0),
        NULLIF(l->>'advance','')::numeric, NULLIF(l->>'unpaid','')::numeric, v_pos);
    v_pos := v_pos + 1;
  END LOOP;
END; $$;

CREATE OR REPLACE FUNCTION public.ns_payroll_runs_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN PERFORM public.ns_hr_payroll_sync(NEW.org_id, NEW.user_id, NEW.data, NEW.created_at); RETURN NEW; END; $$;
CREATE OR REPLACE FUNCTION public.ns_payroll_runs_unsync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN DELETE FROM public.ns_hr_payroll_runs WHERE id = COALESCE(OLD.data->>'id', OLD.id); RETURN OLD; END; $$;

DROP TRIGGER IF EXISTS ns_payroll_runs_sync_trg ON public.ns_payroll_runs;
CREATE TRIGGER ns_payroll_runs_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_payroll_runs FOR EACH ROW EXECUTE FUNCTION public.ns_payroll_runs_sync();
DROP TRIGGER IF EXISTS ns_payroll_runs_unsync_trg ON public.ns_payroll_runs;
CREATE TRIGGER ns_payroll_runs_unsync_trg AFTER DELETE ON public.ns_payroll_runs FOR EACH ROW EXECUTE FUNCTION public.ns_payroll_runs_unsync();

-- Backfill every run already in the JSONB.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT org_id, user_id, data, created_at FROM public.ns_payroll_runs WHERE data ? 'id' LOOP
    PERFORM public.ns_hr_payroll_sync(r.org_id, r.user_id, r.data, r.created_at);
  END LOOP;
END $$;
