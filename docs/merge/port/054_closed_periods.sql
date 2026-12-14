-- A period can be closed, and closing it means something.
--
-- The accounting module computes a trial balance, an income statement and a balance
-- sheet over any date range, and it can generate the closing entry that moves revenue
-- and expenses into retained earnings. What it could not do is stop anyone posting a
-- sale dated 3 November into November after November had been reported. A figure that
-- changes after it has been used is not a figure: the P&L a manager printed on the 5th
-- and the one they print on the 20th disagree, and the VAT already filed stops matching
-- the books.
--
-- A closed period is a row here. It is not a flag on the company and not a date on the
-- settings, because a company closes one month at a time and reopens one at a time.
--
-- It is also reopenable on purpose. A lock with no key gets worked around the worst
-- possible way — someone edits the database, or dates the correction into the following
-- month, and now the books are wrong in two places instead of one. Reopening is
-- recorded: who, when, and the period keeps that record after it is closed again, so a
-- reopened month is visible as a reopened month rather than looking untouched.

CREATE TABLE IF NOT EXISTS public.ns_closed_periods (
  org_id text NOT NULL,
  period text NOT NULL,
  closed_at timestamp with time zone NOT NULL DEFAULT now(),
  closed_by uuid,
  closed_by_name text,
  reopened_at timestamp with time zone,
  reopened_by uuid,
  reopened_by_name text,
  CONSTRAINT ns_closed_periods_pkey PRIMARY KEY (org_id, period),
  CONSTRAINT ns_closed_periods_period_shape CHECK (period ~ '^[0-9]{4}-[0-9]{2}$')
);

ALTER TABLE public.ns_closed_periods ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ns_closed_periods_org ON public.ns_closed_periods;
-- every member of the company can see that a period is closed; only the roles that
-- keep the books can close or reopen one
CREATE POLICY ns_closed_periods_org ON public.ns_closed_periods
  USING (org_id IN (SELECT public.ns_my_orgs()))
  WITH CHECK (org_id IN (SELECT public.ns_orgs_with_roles(ARRAY['owner'::text, 'manager'::text, 'accountant'::text])));

CREATE OR REPLACE FUNCTION public.ns_period_is_closed(p_org text, p_date date)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.ns_closed_periods
     WHERE org_id = p_org
       AND period = to_char(p_date, 'YYYY-MM')
       AND reopened_at IS NULL
  );
$$;

-- The guard lives in the function every journal write already goes through, so it is on
-- the live path rather than in a form. A direct INSERT would bypass it; the table is
-- only written through ns_journal_save and ns_apply_op, and the dead-table test names
-- any new writer that appears.
CREATE OR REPLACE FUNCTION public.ns_journal_period_guard()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF public.ns_period_is_closed(NEW.org_id, NEW.entry_date) THEN
    RAISE EXCEPTION 'period % is closed for company %', to_char(NEW.entry_date, 'YYYY-MM'), NEW.org_id
      USING ERRCODE = 'check_violation',
            HINT = 'reopen the period in settings, or post the entry into an open period';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ns_journal_period_guard ON public.ns_journal_entries;
CREATE TRIGGER ns_journal_period_guard
  BEFORE INSERT OR UPDATE OF entry_date ON public.ns_journal_entries
  FOR EACH ROW EXECUTE FUNCTION public.ns_journal_period_guard();

-- Closing and reopening are two calls with a name attached, so the record says who.
CREATE OR REPLACE FUNCTION public.ns_period_close(p_period text, p_user uuid, p_org text, p_name text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  INSERT INTO public.ns_closed_periods (org_id, period, closed_at, closed_by, closed_by_name)
  VALUES (p_org, p_period, now(), p_user, p_name)
  ON CONFLICT (org_id, period) DO UPDATE
    SET closed_at = now(), closed_by = p_user, closed_by_name = p_name, reopened_at = NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.ns_period_reopen(p_period text, p_user uuid, p_org text, p_name text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  UPDATE public.ns_closed_periods
     SET reopened_at = now(), reopened_by = p_user, reopened_by_name = p_name
   WHERE org_id = p_org AND period = p_period AND reopened_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'period % is not closed for company %', p_period, p_org USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.ns_period_close(text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ns_period_reopen(text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ns_period_is_closed(text, date) FROM PUBLIC;
