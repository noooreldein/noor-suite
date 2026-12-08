-- =============================================================================
-- Noor Suite — PostgreSQL bootstrap (plain PostgreSQL, no Supabase project)
-- =============================================================================
-- Supabase projects ship a set of API roles and an `auth` schema. A plain
-- PostgreSQL server does not, so this script creates the same scaffolding
-- before Supabase Auth (GoTrue) and PostgREST start:
--
--   anon           the role an unauthenticated request runs as
--   authenticated  the role a signed-in request runs as
--   service_role   bypasses RLS (server-side only, never in the browser)
--   authenticator  the login PostgREST uses; it switches to the role in the JWT
--   supabase_auth_admin  owns the auth schema and runs GoTrue's migrations
--
-- It is idempotent: safe to run on every start.
-- =============================================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    CREATE ROLE authenticator LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    CREATE ROLE supabase_auth_admin LOGIN CREATEROLE;
  END IF;
END $$;

-- passwords come from the environment at deploy time (see deploy/start.sh)
ALTER ROLE authenticator WITH PASSWORD :'authenticator_password';
ALTER ROLE supabase_auth_admin WITH PASSWORD :'auth_admin_password';
GRANT anon, authenticated, service_role TO authenticator;

CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION supabase_auth_admin;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT ALL ON SCHEMA auth TO supabase_auth_admin;
ALTER ROLE supabase_auth_admin SET search_path = auth;

CREATE EXTENSION IF NOT EXISTS pgcrypto;
