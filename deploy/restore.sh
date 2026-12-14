#!/bin/sh
# Puts a dump back into the running database.
#   ./restore.sh backups/noor-20261208-160000.dump
# Stops the API first so nothing writes while the tables are replaced.
set -eu
cd "$(dirname "$0")"
[ $# -eq 1 ] || { echo "usage: ./restore.sh <file.dump>"; exit 1; }
file=$1
[ -f "$file" ] || { echo "no such file: $file"; exit 1; }
[ -f .env ] || { echo "no .env — run ./start.sh first"; exit 1; }

set -a; . ./.env; set +a

echo "restore: stopping the API"
docker compose stop web rest auth

echo "restore: loading $file"
# --no-privileges drops every GRANT the dump carries. The rows come back and the
# app cannot read a single one: the first request after a restore answers
# 42501 "permission denied for table ns_files", which reads like a broken door
# and is really a restore that threw the permissions away. Keep --no-owner (the
# dump's owner may not exist on the target) and keep the privileges.
#
# pg_restore does not stop on an error and still exits 0: it prints what it
# skipped and the script used to carry on. A restore that reported errors is not
# a restore, so the errors are captured and turned into a refusal below.
errors=/tmp/restore-errors.txt
: > "$errors"
if ! docker compose exec -T db pg_restore -U postgres -d "$POSTGRES_DB" \
  --clean --if-exists --no-owner < "$file" 2> "$errors"; then
  echo "restore: pg_restore failed" >&2
  sed -n '1,20p' "$errors" >&2
  exit 1
fi
if grep -qi 'error' "$errors"; then
  echo "restore: pg_restore reported errors — the database is not what the dump held" >&2
  sed -n '1,20p' "$errors" >&2
  exit 1
fi

# ---- the accounts are part of the backup, or the backup is not a backup -------
# This is the defect the compose gate found on 14 Dec: the dump came back with the
# invoices and the files and no auth schema at all, Supabase Auth could not start
# (no schema_migrations, no schema for its search_path), and the product answered
# 502 to every sign-in while restore.sh printed "done". A restore that ends
# cheerfully while nobody can sign in is worse than one that fails.
schemas=$(docker compose exec -T db psql -U postgres -d "$POSTGRES_DB" -tAc \
  "select string_agg(nspname, ' ' order by nspname) from pg_namespace where nspname not like 'pg_%' and nspname <> 'information_schema'")
echo "restore: schemas after load: ${schemas:-none}"
users=$(docker compose exec -T db psql -U postgres -d "$POSTGRES_DB" -tAc \
  "select count(*) from auth.users" 2>/dev/null || echo missing)
if [ "$users" = "missing" ]; then
  echo "restore: the dump carries no auth.users — this backup does not include the user accounts," >&2
  echo "restore: so a restore of it leaves a system nobody can sign in to. Refusing to call it done." >&2
  exit 1
fi
echo "restore: accounts in the dump: $users"
migrations=$(docker compose exec -T db psql -U postgres -d "$POSTGRES_DB" -tAc \
  "select count(*) from auth.schema_migrations" 2>/dev/null || echo missing)
echo "restore: GoTrue's own migration rows in the dump: $migrations"
if [ -n "${EXPECT_USERS:-}" ] && [ "$users" -lt "$EXPECT_USERS" ]; then
  echo "restore: the database had $EXPECT_USERS account(s) before the backup and $users came back" >&2
  exit 1
fi

# The scaffolding a database dump cannot carry: the auth schema's owner, its grants, and the
# role setting that gives Supabase Auth a schema to write in.
# pg_restore runs --no-owner, so the auth
# schema comes back owned by postgres, and the ACL the dump recorded does not mention
# supabase_auth_admin at all - an owner's own rights are implicit and never appear in it. The
# role that Supabase Auth connects as therefore has no USAGE on its own schema, which Postgres
# reports two ways: "permission denied for schema auth" when it names a table, and "no schema has
# been selected to create in" when it does not. Both are the same missing ownership.
echo "restore: giving the auth schema back to the role that owns it on a fresh install"
docker compose exec -T db psql -U postgres -d "$POSTGRES_DB" -q -v ON_ERROR_STOP=1 -c \
  "alter schema auth owner to supabase_auth_admin; grant usage on schema auth to anon, authenticated, service_role;"

# The schema is not enough: every table, sequence and function inside it came back owned by
# postgres too, so the auth role can see the schema and still cannot read its own tables -
# "permission denied for table schema_migrations", which is the same fault one level down.
echo "restore: giving the objects inside the auth schema back to that role as well"
docker compose exec -T db psql -U postgres -d "$POSTGRES_DB" -q -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare r record;
begin
  for r in select tablename from pg_tables where schemaname = 'auth' loop
    execute format('alter table auth.%I owner to supabase_auth_admin', r.tablename);
  end loop;
  for r in select sequencename from pg_sequences where schemaname = 'auth' loop
    execute format('alter sequence auth.%I owner to supabase_auth_admin', r.sequencename);
  end loop;
  for r in select p.oid::regprocedure as sig from pg_proc p
             join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'auth' loop
    execute format('alter function %s owner to supabase_auth_admin', r.sig);
  end loop;
  for r in select viewname from pg_views where schemaname = 'auth' loop
    execute format('alter view auth.%I owner to supabase_auth_admin', r.viewname);
  end loop;
end $$;
SQL

echo "restore: re-applying the bootstrap the dump cannot carry (roles, auth schema, search_path)"
docker compose exec -T db sh -c 'psql -q -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v authenticator_password="$AUTHENTICATOR_PASSWORD" -v auth_admin_password="$AUTH_ADMIN_PASSWORD" \
  -f /noor/00-bootstrap.sql'

docker compose exec -T db psql -U postgres -d "$POSTGRES_DB" -qtA -c \
  "select 'schema auth owner: ' || pg_get_userbyid(nspowner) || ' acl: ' || coalesce(nspacl::text,'(default)') from pg_namespace where nspname='auth'"
docker compose exec -T db psql -U postgres -d "$POSTGRES_DB" -qtA -c \
  "select 'role supabase_auth_admin config: ' || coalesce(array_to_string(rolconfig,','),'(none)') from pg_roles where rolname='supabase_auth_admin'"

# The first thing Supabase Auth does on start is CREATE TABLE in the auth schema as
# supabase_auth_admin. If that role cannot, GoTrue dies with "no schema has been selected to
# create in" and the product answers 502 to every sign-in - which is exactly what this gate
# found. Prove the thing the auth container is about to do, here, where the message can say
# what is wrong, instead of letting the API come back up over a dead sign-in.
docker compose exec -T db psql -U postgres -d "$POSTGRES_DB" -qtA -c \
  "set role supabase_auth_admin; set search_path = auth; select 'search_path inside the auth role: ' || current_setting('search_path'); select 'can it see its own migration table: ' || coalesce((select count(*)::text from auth.schema_migrations), 'no table');"
if ! docker compose exec -T db psql -U postgres -d "$POSTGRES_DB" -q -v ON_ERROR_STOP=1 -c \
  "set role supabase_auth_admin; set search_path = auth; create table ns_restore_probe(x int); drop table ns_restore_probe;" >/dev/null; then
  echo "restore: supabase_auth_admin cannot create a table in the auth schema, so Supabase Auth" >&2
  echo "restore: will not start and nobody can sign in. The schema is not the one it owns." >&2
  exit 1
fi
echo "restore: the auth role can create in the auth schema"

# the files: a dump restores the rows, this restores what they point at
files="${file%.dump}-files.tar"
if [ -f "$files" ]; then
  echo "restore: putting the files back"
  # after a clean start the storage gateway needs a moment: this waits for it
  docker compose run --rm --no-deps -T files-init >/dev/null
  tar -C backups -xf "$files"
  # The first entry names the directory the archive expands to. Read it without a pipeline:
  # `tar -tf ... | head -1 | cut -d/ -f1` succeeds even when tar fails, leaving an empty name,
  # and the sync below would then push /backup itself at the bucket.
  listing=$(tar -tf "$files") || { echo "restore: cannot read $files" >&2; exit 1; }
  dir=$(printf '%s\n' "$listing" | head -1 | cut -d/ -f1)
  [ -n "$dir" ] || { echo "restore: $files names no directory" >&2; exit 1; }
  docker compose run --rm --no-deps -T --user "$(id -u):$(id -g)" -v "$PWD/backups:/backup" --entrypoint aws files-init \
    --endpoint-url http://files:8333 s3 sync "/backup/$dir" s3://noor-files --only-show-errors
  rm -rf "backups/$dir"
else
  echo "restore: no $files — the database is back but the attachments are not" >&2
fi

# The dump replaced every table, so PostgREST's schema cache is describing
# tables that were dropped and recreated a second ago. Until it reloads, its
# answer to any query is PGRST205 "could not find the table in the schema
# cache" — which the file door reports as a failed lookup and the app shows as
# a 502 on a file that is sitting right there. migrate.sh does this on a normal
# start; a restore has to do it itself.
echo "restore: telling PostgREST the schema changed"
docker compose exec -T db psql -U postgres -d "$POSTGRES_DB" -q -c "NOTIFY pgrst, 'reload schema'"

echo "restore: starting the API again"
# files-api belongs here: a restore that leaves the file door down answers 502
# to every download, and the data looks lost when it is all there. It starts
# FIRST, and the proxy that fronts it starts after the door is healthy: a proxy
# that comes up while the door does not exist yet answers 502 for every request
# even once the door is listening.
docker compose start auth rest files-api
docker compose up -d --wait files-api || echo "restore: the file door did not report healthy — check files-api" >&2
docker compose start web
echo "restore: done — reload the page"
