#!/bin/sh
# A table the app reads is a table the signed-in role can read.
#
#   PGHOST=... PGUSER=... sh tests/sql/table-grants.sh
#
# Why this exists: seven tables were created after the grants migration and nobody
# noticed, because the database everyone developed against had been built by hand
# before those migrations existed. The policies allowed the rows; the grant denied the
# table; the app showed «تعذر تحميل» on a screen that looked like a network problem.
set -eu
. "$(dirname "$0")/_preflight.sh"
require_suite_schema
. "$(dirname "$0")/_checks.sh"

DB=${PGDATABASE:-postgres}

# Every table carrying a policy is a table the app is meant to reach, so every one of
# them must be granted to the signed-in role. This is the general shape of the bug, not
# the seven names, so a table added tomorrow without a grant fails here.
MISSING=$(psql -w -qtA -d "$DB" -c "
  select coalesce(string_agg(c.relname, ' ' order by c.relname), '')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
    and exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)
    and not has_table_privilege('authenticated', c.oid, 'SELECT')")
if [ -z "$MISSING" ]; then
  check 0 "every table with a policy is readable by authenticated"
else
  check 1 "every table with a policy is readable by authenticated (missing: $MISSING)"
fi

# And the same tables must be writable, because the app writes most of them.
NOWRITE=$(psql -w -qtA -d "$DB" -c "
  select coalesce(string_agg(c.relname, ' ' order by c.relname), '')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
    and exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)
    and not has_table_privilege('authenticated', c.oid, 'INSERT')")
if [ -z "$NOWRITE" ]; then
  check 0 "every table with a policy is writable by authenticated"
else
  check 1 "every table with a policy is writable by authenticated (missing: $NOWRITE)"
fi

# The signed-out role may hold a grant — the original schema hands anon SELECT and lets
# the policies decide — but only where row security is actually on. A table anon can
# read with security disabled is a table anyone can read.
OPEN=$(psql -w -qtA -d "$DB" -c "
  select coalesce(string_agg(c.relname, ' ' order by c.relname), '')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
    and has_table_privilege('anon', c.oid, 'SELECT')
    and not c.relrowsecurity")
if [ -z "$OPEN" ]; then
  check 0 "every table the signed-out role can read has row security on"
else
  check 1 "every table the signed-out role can read has row security on (no RLS: $OPEN)"
fi

finish "table grants" "a table the app reads is a table the signed-in role can read"
