#!/bin/sh
# Does docs/supabase-schema.sql still match the migrations?
#
#   PGHOST=... PGUSER=... sh tests/sql/schema-drift.sh
#
# Builds two databases from empty: one from the schema file alone, one from the
# schema file followed by every migration in docs/merge/port. If the two schemas
# differ, the dump has drifted from the migrations (or a migration changes the
# schema without the dump being regenerated), and the build fails.
#
# The dump is the definition a fresh install uses; the migrations are the record
# of how it got there. They must agree, or one of them is lying to somebody.
set -eu

. "$(dirname "$0")/_preflight.sh"
PSQL="psql -q -v ON_ERROR_STOP=1"
DUMP_A=drift_a
DUMP_B=drift_b

for db in "$DUMP_A" "$DUMP_B"; do
  psql -q -c "drop database if exists $db" -c "create database $db"
  $PSQL -d "$db" <<'SQL'
CREATE SCHEMA IF NOT EXISTS auth;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;
CREATE TABLE IF NOT EXISTS auth.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE,
  encrypted_password text,
  raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
SQL
  $PSQL -d "$db" -f deploy/db/10-supabase-compat.sql >/dev/null
  $PSQL -d "$db" -f docs/supabase-schema.sql >/dev/null
done

for f in docs/merge/port/*.sql; do
  echo "drift: applying $(basename "$f") to $DUMP_B"
  $PSQL -d "$DUMP_B" -f "$f" >/dev/null
done

norm() {
  pg_dump --schema-only --no-owner --no-comments --schema=public "$1" \
    | grep -v -E '^\\(un)?restrict' \
    | grep -v -E '^(--|SET |SELECT pg_catalog|$)' \
    | sed -E 's/ SET \(pg_attver=[0-9]+\)//' \
    | grep -v -E '^[[:space:]]*--' \
    | grep -v -E '^$' \
    | sed 's/[[:space:]]*$//'
}
norm "$DUMP_A" > /tmp/drift_a.sql
norm "$DUMP_B" > /tmp/drift_b.sql

if diff -q /tmp/drift_a.sql /tmp/drift_b.sql >/dev/null; then
  echo "drift: OK — the schema file and the migrations describe the same schema"
else
  echo "drift: FAILED — the schema file and the migrations disagree:" >&2
  diff -u /tmp/drift_a.sql /tmp/drift_b.sql | head -80 >&2
  exit 1
fi

# Before any of that: two shapes that make a migration quietly do nothing — an
# open transaction rolled back at end of file, and a table created twice.
sh tests/sql/migration-shape.sh

# The same database also proves the function door: any definer function that takes
# a company id must check membership or be unreachable from the API.
PGDATABASE="$DUMP_B" sh tests/sql/function-guards.sh

# And the references: a column that names a row in another table must hold the
# same type as that row's id, and the app's own row maps must name real columns.
# Both drift classes here fail only when a customer writes the row, so they are
# checked against the schema the customer gets.
PGDATABASE="$DUMP_B" sh tests/sql/reference-types.sh

# And the sweep that came out of the port: no function or trigger may read a
# table that stopped taking writes. Three defects in one afternoon were guards
# pointed at tables the app had replaced, so this fails the build instead.
PGDATABASE="$DUMP_B" sh tests/sql/dead-table-refs.sh

# And the stock contract: the stock function sets a quantity, never applies a
# movement and never goes below zero. The restaurant fork called it with a
# movement and wiped a shelf; this keeps the next caller from doing the same.
PGDATABASE="$DUMP_B" sh tests/sql/stock-apply-contract.sh

# And the branch guards must name the table the app writes. 042 pointed them at
# ns_branches, which refuses every sale with a branch; this keeps them at
# ns_op_branches and proves a missing branch is still refused.
PGDATABASE="$DUMP_B" sh tests/sql/branch-reference-guards.sh

# And the operation engine cannot write a branch into the JSONB archive: it writes
# whatever table name it is given, and a branch belongs in ns_op_branches.
PGDATABASE="$DUMP_B" sh tests/sql/apply-op-branch-refusal.sh

# And an invoice written by the app must name a partner and a branch that exist in
# its company: the keys are on ns_invoice_docs, the table the app writes.
PGDATABASE="$DUMP_B" sh tests/sql/invoice-reference-fks.sh
