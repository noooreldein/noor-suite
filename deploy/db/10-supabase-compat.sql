-- =============================================================================
-- Noor Suite — Supabase compatibility helpers (run AFTER Supabase Auth's
-- own migrations, which create the auth schema tables)
-- =============================================================================
-- PostgREST passes the verified JWT to PostgreSQL as the `request.jwt.claims`
-- setting. Supabase's hosted images expose that as auth.uid() / auth.role() /
-- auth.email(); every RLS policy in docs/supabase-schema.sql depends on them.
-- GoTrue's own migration defines a legacy version that reads only the
-- per-claim setting, which PostgREST 12+ no longer sets, so we replace them
-- with the claim-based definitions here. Idempotent.
-- =============================================================================
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

CREATE OR REPLACE FUNCTION auth.role() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

CREATE OR REPLACE FUNCTION auth.email() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.email', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email')
  )::text
$$;

CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb
LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$$;

GRANT EXECUTE ON FUNCTION auth.uid(), auth.role(), auth.email(), auth.jwt()
  TO anon, authenticated, service_role;
