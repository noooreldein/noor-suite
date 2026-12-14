-- A cap we hold, not one the provider holds.
--
-- The runner could call a model as often as its key allowed. On a free tier that
-- is fine until the tier quietly starts charging, at which point the limit that
-- stops the bill is somebody else's number and it arrives as an invoice.
--
-- This is our number: a count of model calls per company per day, kept in the
-- database so a restart of the runner does not reset it, and taken atomically
-- before the call rather than counted after it. When the day's count is spent the
-- function answers budget_exhausted and the runner refuses without calling out.
CREATE TABLE IF NOT EXISTS public.ns_ai_usage (
    org_id text NOT NULL,
    day date NOT NULL DEFAULT CURRENT_DATE,
    calls integer NOT NULL DEFAULT 0,
    PRIMARY KEY (org_id, day)
);
ALTER TABLE public.ns_ai_usage ENABLE ROW LEVEL SECURITY;
-- no policy and no grant: no client reads or writes this table. The only way in is
-- the function below, which is what makes the count trustworthy.
REVOKE ALL ON public.ns_ai_usage FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.ns_ai_budget_take(p_org text, p_limit integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_calls integer;
BEGIN
  IF p_org IS NULL OR p_org = '' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'no_org');
  END IF;
  -- a caller may only spend its own company's budget
  IF p_org NOT IN (SELECT public.ns_my_orgs()) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_a_member');
  END IF;
  -- p_limit <= 0 means no cap configured on this deployment
  IF p_limit IS NULL OR p_limit <= 0 THEN
    RETURN jsonb_build_object('ok', true, 'limit', NULL, 'used', NULL);
  END IF;

  INSERT INTO public.ns_ai_usage (org_id, day, calls)
  VALUES (p_org, CURRENT_DATE, 1)
  ON CONFLICT (org_id, day) DO UPDATE
    SET calls = public.ns_ai_usage.calls + 1
    WHERE public.ns_ai_usage.calls < p_limit
  RETURNING calls INTO v_calls;

  IF v_calls IS NULL THEN
    SELECT calls INTO v_calls FROM public.ns_ai_usage WHERE org_id = p_org AND day = CURRENT_DATE;
    RETURN jsonb_build_object('ok', false, 'code', 'budget_exhausted', 'limit', p_limit, 'used', COALESCE(v_calls, 0));
  END IF;
  RETURN jsonb_build_object('ok', true, 'limit', p_limit, 'used', v_calls);
END $$;

REVOKE ALL ON FUNCTION public.ns_ai_budget_take(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ns_ai_budget_take(text, integer) TO authenticated;

-- what has been spent today, for an owner who wants to see it
CREATE OR REPLACE FUNCTION public.ns_ai_budget_used(p_org text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object(
    'day', CURRENT_DATE,
    'used', COALESCE((SELECT calls FROM public.ns_ai_usage
                       WHERE org_id = p_org AND day = CURRENT_DATE
                         AND p_org IN (SELECT public.ns_my_orgs())), 0)
  );
$$;

REVOKE ALL ON FUNCTION public.ns_ai_budget_used(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ns_ai_budget_used(text) TO authenticated;
