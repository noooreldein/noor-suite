-- ---------------------------------------------------------------------------
-- 016 — the HR set: employees, advances, leaves
--
-- Attendance is deliberately not in this file: the collection is empty in every
-- company here, so there is no shape to check a migration against, and inventing
-- one would be guessing. It moves when there are rows to verify.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ns_hr_employees (
  id            text PRIMARY KEY,
  org_id        text NOT NULL,
  user_id       uuid,
  name          text NOT NULL DEFAULT '',
  role          text,
  department    text,
  phone         text,
  salary        numeric(14,2) NOT NULL DEFAULT 0,
  allowances    numeric(14,2) NOT NULL DEFAULT 0,
  deductions    numeric(14,2) NOT NULL DEFAULT 0,
  leave_balance numeric(6,2),
  hired_at      date,
  salary_history jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ns_hr_employees_org_idx ON public.ns_hr_employees (org_id, name);

CREATE TABLE IF NOT EXISTS public.ns_hr_advances (
  id          text PRIMARY KEY,
  org_id      text NOT NULL,
  user_id     uuid,
  employee_id text,
  amount      numeric(14,2) NOT NULL DEFAULT 0,
  remaining   numeric(14,2) NOT NULL DEFAULT 0,
  issued_on   date,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ns_hr_advances_org_idx ON public.ns_hr_advances (org_id, employee_id);

CREATE TABLE IF NOT EXISTS public.ns_hr_leaves (
  id           text PRIMARY KEY,
  org_id       text NOT NULL,
  user_id      uuid,
  employee_id  text,
  leave_type   text,
  from_date    date,
  to_date      date,
  days         numeric(6,2) NOT NULL DEFAULT 0,
  status       text,
  requested_at timestamptz,
  approved_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ns_hr_leaves_org_idx ON public.ns_hr_leaves (org_id, employee_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ns_hr_employees','ns_hr_advances','ns_hr_leaves'] LOOP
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

INSERT INTO public.ns_hr_employees (id, org_id, user_id, name, role, department, phone, salary, allowances, deductions, leave_balance, hired_at, salary_history, created_at, updated_at)
SELECT COALESCE(e.data->>'id', e.id), e.org_id, e.user_id, COALESCE(e.data->>'name', ''),
       NULLIF(e.data->>'role', ''), NULLIF(e.data->>'department', ''), NULLIF(e.data->>'phone', ''),
       COALESCE(NULLIF(e.data->>'salary', '')::numeric, 0),
       COALESCE(NULLIF(e.data->>'allowances', '')::numeric, 0),
       COALESCE(NULLIF(e.data->>'deductions', '')::numeric, 0),
       NULLIF(e.data->>'leaveBalance', '')::numeric,
       NULLIF(e.data->>'hiredAt', '')::date, e.data->'salaryHistory',
       COALESCE(NULLIF(e.data->>'createdAt', '')::timestamptz, e.created_at, now()),
       COALESCE(e.updated_at, e.created_at, now())
FROM public.ns_employees e WHERE e.data ? 'id'
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.ns_hr_advances (id, org_id, user_id, employee_id, amount, remaining, issued_on, created_at, updated_at)
SELECT COALESCE(a.data->>'id', a.id), a.org_id, a.user_id, NULLIF(a.data->>'employeeId', ''),
       COALESCE(NULLIF(a.data->>'amount', '')::numeric, 0), COALESCE(NULLIF(a.data->>'remaining', '')::numeric, 0),
       NULLIF(a.data->>'date', '')::date,
       COALESCE(NULLIF(a.data->>'createdAt', '')::timestamptz, a.created_at, now()),
       COALESCE(a.updated_at, a.created_at, now())
FROM public.ns_advances a WHERE a.data ? 'id'
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.ns_hr_leaves (id, org_id, user_id, employee_id, leave_type, from_date, to_date, days, status, requested_at, approved_at, created_at, updated_at)
SELECT COALESCE(l.data->>'id', l.id), l.org_id, l.user_id, NULLIF(l.data->>'employeeId', ''),
       NULLIF(l.data->>'type', ''), NULLIF(l.data->>'from', '')::date, NULLIF(l.data->>'to', '')::date,
       COALESCE(NULLIF(l.data->>'days', '')::numeric, 0), NULLIF(l.data->>'status', ''),
       NULLIF(l.data->>'requestedAt', '')::timestamptz, NULLIF(l.data->>'approvedAt', '')::timestamptz,
       COALESCE(NULLIF(l.data->>'createdAt', '')::timestamptz, l.created_at, now()),
       COALESCE(l.updated_at, l.created_at, now())
FROM public.ns_leaves l WHERE l.data ? 'id'
ON CONFLICT (id) DO NOTHING;

-- keep them true from the JSONB while the write path is still the old one
CREATE OR REPLACE FUNCTION public.ns_hr_sync(p_which text, p_org text, p_user uuid, p_data jsonb, p_created timestamptz, p_updated timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id text := COALESCE(p_data->>'id', '');
BEGIN
  IF p_org IS NULL OR v_id = '' THEN RETURN; END IF;
  IF p_which = 'employees' THEN
    INSERT INTO public.ns_hr_employees (id, org_id, user_id, name, role, department, phone, salary, allowances, deductions, leave_balance, hired_at, salary_history, created_at, updated_at)
    VALUES (v_id, p_org, p_user, COALESCE(p_data->>'name',''), NULLIF(p_data->>'role',''), NULLIF(p_data->>'department',''),
            NULLIF(p_data->>'phone',''), COALESCE(NULLIF(p_data->>'salary','')::numeric,0),
            COALESCE(NULLIF(p_data->>'allowances','')::numeric,0), COALESCE(NULLIF(p_data->>'deductions','')::numeric,0),
            NULLIF(p_data->>'leaveBalance','')::numeric, NULLIF(p_data->>'hiredAt','')::date, p_data->'salaryHistory',
            COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, department = EXCLUDED.department,
      phone = EXCLUDED.phone, salary = EXCLUDED.salary, allowances = EXCLUDED.allowances, deductions = EXCLUDED.deductions,
      leave_balance = EXCLUDED.leave_balance, hired_at = EXCLUDED.hired_at, salary_history = EXCLUDED.salary_history, updated_at = now();
  ELSIF p_which = 'advances' THEN
    INSERT INTO public.ns_hr_advances (id, org_id, user_id, employee_id, amount, remaining, issued_on, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'employeeId',''), COALESCE(NULLIF(p_data->>'amount','')::numeric,0),
            COALESCE(NULLIF(p_data->>'remaining','')::numeric,0), NULLIF(p_data->>'date','')::date,
            COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET employee_id = EXCLUDED.employee_id, amount = EXCLUDED.amount,
      remaining = EXCLUDED.remaining, issued_on = EXCLUDED.issued_on, updated_at = now();
  ELSIF p_which = 'leaves' THEN
    INSERT INTO public.ns_hr_leaves (id, org_id, user_id, employee_id, leave_type, from_date, to_date, days, status, requested_at, approved_at, created_at, updated_at)
    VALUES (v_id, p_org, p_user, NULLIF(p_data->>'employeeId',''), NULLIF(p_data->>'type',''),
            NULLIF(p_data->>'from','')::date, NULLIF(p_data->>'to','')::date,
            COALESCE(NULLIF(p_data->>'days','')::numeric,0), NULLIF(p_data->>'status',''),
            NULLIF(p_data->>'requestedAt','')::timestamptz, NULLIF(p_data->>'approvedAt','')::timestamptz,
            COALESCE(p_created, now()), now())
    ON CONFLICT (id) DO UPDATE SET employee_id = EXCLUDED.employee_id, leave_type = EXCLUDED.leave_type,
      from_date = EXCLUDED.from_date, to_date = EXCLUDED.to_date, days = EXCLUDED.days, status = EXCLUDED.status,
      requested_at = EXCLUDED.requested_at, approved_at = EXCLUDED.approved_at, updated_at = now();
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.ns_employees_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN PERFORM public.ns_hr_sync('employees', NEW.org_id, NEW.user_id, NEW.data, NEW.created_at, NEW.updated_at); RETURN NEW; END; $$;
CREATE OR REPLACE FUNCTION public.ns_advances_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN PERFORM public.ns_hr_sync('advances', NEW.org_id, NEW.user_id, NEW.data, NEW.created_at, NEW.updated_at); RETURN NEW; END; $$;
CREATE OR REPLACE FUNCTION public.ns_leaves_sync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN PERFORM public.ns_hr_sync('leaves', NEW.org_id, NEW.user_id, NEW.data, NEW.created_at, NEW.updated_at); RETURN NEW; END; $$;

DROP TRIGGER IF EXISTS ns_employees_sync_trg ON public.ns_employees;
CREATE TRIGGER ns_employees_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_employees FOR EACH ROW EXECUTE FUNCTION public.ns_employees_sync();
DROP TRIGGER IF EXISTS ns_advances_sync_trg ON public.ns_advances;
CREATE TRIGGER ns_advances_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_advances FOR EACH ROW EXECUTE FUNCTION public.ns_advances_sync();
DROP TRIGGER IF EXISTS ns_leaves_sync_trg ON public.ns_leaves;
CREATE TRIGGER ns_leaves_sync_trg AFTER INSERT OR UPDATE OF data ON public.ns_leaves FOR EACH ROW EXECUTE FUNCTION public.ns_leaves_sync();

-- A row deleted in the JSONB must disappear from the ported table too, or the
-- read switch resurrects every employee anyone ever removed.
CREATE OR REPLACE FUNCTION public.ns_hr_unsync() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_TABLE_NAME = 'ns_employees' THEN DELETE FROM public.ns_hr_employees WHERE id = COALESCE(OLD.data->>'id', OLD.id);
  ELSIF TG_TABLE_NAME = 'ns_advances' THEN DELETE FROM public.ns_hr_advances WHERE id = COALESCE(OLD.data->>'id', OLD.id);
  ELSIF TG_TABLE_NAME = 'ns_leaves' THEN DELETE FROM public.ns_hr_leaves WHERE id = COALESCE(OLD.data->>'id', OLD.id);
  END IF;
  RETURN OLD;
END; $$;

DROP TRIGGER IF EXISTS ns_employees_unsync_trg ON public.ns_employees;
CREATE TRIGGER ns_employees_unsync_trg AFTER DELETE ON public.ns_employees FOR EACH ROW EXECUTE FUNCTION public.ns_hr_unsync();
DROP TRIGGER IF EXISTS ns_advances_unsync_trg ON public.ns_advances;
CREATE TRIGGER ns_advances_unsync_trg AFTER DELETE ON public.ns_advances FOR EACH ROW EXECUTE FUNCTION public.ns_hr_unsync();
DROP TRIGGER IF EXISTS ns_leaves_unsync_trg ON public.ns_leaves;
CREATE TRIGGER ns_leaves_unsync_trg AFTER DELETE ON public.ns_leaves FOR EACH ROW EXECUTE FUNCTION public.ns_hr_unsync();
