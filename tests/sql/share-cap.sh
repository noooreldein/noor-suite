#!/bin/sh
# A public link is a public write endpoint, and it has a ceiling.
#
#   PGHOST=... PGUSER=... sh tests/sql/share-cap.sh
#
# ns_share_approve is granted to anon on purpose — the link is the authorization — but it wrote
# a row per call, forever. This proves the cap refuses after five in an hour, and that the
# refusal wrote nothing.
set -eu
. "$(dirname "$0")/_preflight.sh"
DB=share_cap
PSQL="psql -q -v ON_ERROR_STOP=1 -At -d $DB"
psql -q -c "drop database if exists $DB" -c "create database $DB"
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
$PSQL -c "create extension if not exists pgcrypto" >/dev/null
cleanup() { psql -q -d postgres -c "drop database if exists $DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT
. "$(dirname "$0")/_checks.sh"

$PSQL >/dev/null <<'SQL'
INSERT INTO public.ns_share_links (id, org_id, token_hash, doc_id, doc_type, revision, snapshot, expires_at)
VALUES ('lnk_cap','org_cap', encode(digest('tok-cap','sha256'),'hex'), 'doc_cap','invoice',1,'{}'::jsonb, now() + interval '1 day');
SQL

for i in 1 2 3 4 5; do
  R=$($PSQL -c "select (public.ns_share_approve('tok-cap','سامي'))->>'ok'")
  if [ "$R" = "true" ]; then check 0 "approval $i is accepted"; else check 1 "approval $i is accepted (got $R)"; fi
done

SIXTH=$($PSQL -c "select (public.ns_share_approve('tok-cap','سامي'))->>'code'")
if [ "$SIXTH" = "too_many" ]; then check 0 "the sixth approval in an hour is refused with a reason"; else check 1 "the sixth approval in an hour is refused with a reason (got $SIXTH)"; fi

ROWS=$($PSQL -c "select count(*) from public.ns_share_approvals where link_id='lnk_cap'")
if [ "$ROWS" = "5" ]; then check 0 "the refused call wrote nothing"; else check 1 "the refused call wrote nothing (rows=$ROWS)"; fi

UNKNOWN=$($PSQL -c "select (public.ns_share_approve('nope','سامي'))->>'code'")
if [ "$UNKNOWN" = "not_found" ]; then check 0 "an unknown token is refused before anything is written"; else check 1 "an unknown token is refused before anything is written (got $UNKNOWN)"; fi

finish "share cap" "a public link has a ceiling"
