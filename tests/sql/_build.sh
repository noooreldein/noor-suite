#!/bin/sh
# Build one database from the dump and every port migration, and print its name.
#
#   PGDATABASE=$(sh tests/sql/_build.sh gate_db)
#
# For the gates that assert something *about a whole schema* — every table is granted, no
# definer function reaches across companies — rather than building their own database and
# testing inside it. They need a schema to look at, and on a CI runner the default database is
# the service container's empty `postgres`, which is how a gate that checks "no table is
# missing a grant" passed vacuously on a database with no tables.
set -eu
DB=${1:?usage: _build.sh <database name>}
. "$(dirname "$0")/_preflight.sh"
psql -q -c "drop database if exists $DB" -c "create database $DB"
PSQL="psql -q -v ON_ERROR_STOP=1 -At -d $DB"
$PSQL >/dev/null <<'SQL'
CREATE SCHEMA IF NOT EXISTS auth;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE);
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
SQL
$PSQL -f deploy/db/10-supabase-compat.sql >/dev/null
$PSQL -f docs/supabase-schema.sql >/dev/null
printf '%s\n' "$DB"
