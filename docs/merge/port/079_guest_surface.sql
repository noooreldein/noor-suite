-- 079 — the guest surface, written down and closed to everything else
--
-- Functions in PostgreSQL are executable by PUBLIC unless someone says otherwise, so "we never
-- granted anon that" and "anon cannot call that" are different statements, and only the second
-- one is true by accident. Measured on this schema before this migration: of 93 functions in
-- public, 13 that are not trigger functions were executable by `anon`, and only the four
-- ns_share_* ones are meant to be. The rest are the app's own RPCs - product, payroll and
-- purchase-order upserts among them - and every one of them is SECURITY DEFINER, which means
-- they run with the owner's rights and rely entirely on their own internal checks to refuse a
-- caller with no account.
--
-- Two things are fixed here, and nothing else:
--
--   1. Every function a signed-out visitor has no business calling loses its PUBLIC and anon
--      EXECUTE. The app's signed-in surface is granted explicitly instead, so the grant is a
--      decision in a file rather than an inheritance from PostgreSQL's default.
--   2. ns_pre_request - the Supabase pre-request hook, which does have to answer unauthenticated
--      requests - pins its search_path. A SECURITY DEFINER function without a pinned path
--      resolves names against the caller's, which is how a definer function becomes a way to
--      run someone else's code with the owner's rights.
--
-- tests/sql/rls-coverage.sh holds both facts: it lists what anon can execute and requires each
-- name to be in tests/sql/rls-anon-allowlist.txt with a reason, and it requires every definer
-- function to pin its path.

-- 1. the hook stays callable by a signed-out request, and stops guessing at its path
ALTER FUNCTION public.ns_pre_request() SET search_path = public, pg_temp;

DO $$
DECLARE
  -- app RPCs a signed-in user calls; PUBLIC and anon lose them, authenticated keeps them
  signed_in text[] := ARRAY[
    'ns_invoice_prefix',
    'ns_purchase_order_receipt_status',
    'ns_payroll_run_upsert',
    'ns_product_upsert',
    'ns_purchase_order_upsert',
    'ns_schema_version',
    'ns_whoami'
  ];
  -- repair is an operator's action, not a signed-in user's: service_role only
  operator_only text[] := ARRAY['ns_repair_missing_branch'];
  f record;
  n text;
BEGIN
  FOREACH n IN ARRAY signed_in LOOP
    FOR f IN
      SELECT p.oid::regprocedure AS sig FROM pg_proc p
      JOIN pg_namespace ns ON ns.oid = p.pronamespace
      WHERE ns.nspname = 'public' AND p.proname = n
    LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f.sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END LOOP;
  END LOOP;

  FOREACH n IN ARRAY operator_only LOOP
    FOR f IN
      SELECT p.oid::regprocedure AS sig FROM pg_proc p
      JOIN pg_namespace ns ON ns.oid = p.pronamespace
      WHERE ns.nspname = 'public' AND p.proname = n
    LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f.sig);
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f.sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    END LOOP;
  END LOOP;
END $$;

-- The two internal tables are reached only through the definer functions above, and both were
-- still granted SELECT and INSERT to authenticated. A grant with no policy is not a guard, it is
-- an outage: the app can name the table, gets nothing back, and reads it as empty rather than
-- forbidden. They hold nothing a signed-in user should query, so the grant goes.
REVOKE ALL ON TABLE public.ns_ai_usage FROM anon, authenticated;
REVOKE ALL ON TABLE public.ns_ops FROM anon, authenticated;
