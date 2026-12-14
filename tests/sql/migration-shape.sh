#!/bin/sh
# Two shapes that make a migration quietly do nothing.
#
#   1. A file that opens BEGIN; and never COMMIT;s. psql runs it, the transaction
#      is still open at end of file, and psql rolls it back: the migration "ran"
#      and changed nothing. Every schema check we had still passed, because the
#      dump had been made from a database where someone had applied the change
#      by hand. (034_project_reference_type.sql shipped like this.)
#
#   2. A table created twice. `CREATE TABLE IF NOT EXISTS` against a name another
#      migration already created is a no-op, so the second file's shape silently
#      loses: a fresh install gets the first file's columns and the app expects
#      the second's. (ns_blueprints: 001_tables.sql and 026_analysis.sql.)
#
# Both are static checks over the migration files, so they cost nothing and catch
# the class before a customer does.
set -eu


. "$(dirname "$0")/_preflight.sh"
DIR=${1:-docs/merge/port}
fail=0

echo "migration-shape: transactions"
for f in "$DIR"/*.sql; do
  begins=$(grep -c '^BEGIN;' "$f" || true)
  commits=$(grep -c '^COMMIT;' "$f" || true)
  if [ "$begins" != "$commits" ]; then
    echo "  $f opens $begins transaction(s) and commits $commits — an open transaction is rolled back at end of file"
    fail=1
  fi
done

echo "migration-shape: tables created more than once"
dupes=$(grep -hoE '^CREATE TABLE (IF NOT EXISTS )?(public\.)?[a-z_][a-z0-9_]*' "$DIR"/*.sql \
  | sed -E 's/^CREATE TABLE (IF NOT EXISTS )?(public\.)?//' | sort | uniq -d)
if [ -n "$dupes" ]; then
  for t in $dupes; do
    echo "  $t is created in: $(grep -lE "^CREATE TABLE (IF NOT EXISTS )?(public\.)?$t\b" "$DIR"/*.sql | tr '\n' ' ')"
  done
  fail=1
fi

if [ "$fail" = "1" ]; then
  echo "migration-shape: FAILED"
  exit 1
fi
echo "migration-shape: OK — every migration commits what it opens and no table is created twice"
