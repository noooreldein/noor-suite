#!/bin/sh
# Sourced by every SQL gate script, before it tests anything.
#
# The gate has to tell two things apart: "the tests failed" and "I could not run the
# tests". Only the first is a test result. A missing database, a psql that is not
# installed or a schema that is not there must stop the gate loudly, because a script
# that cannot reach its subject and reports OK is worse than no script: it is a green
# tick over an empty page.
#
# Exit codes this file uses: 2 means the gate could not run. 1 is left to the test.
#
#   PGHOST=... PGUSER=... PGPASSWORD=... sh tests/sql/whatever.sh
#
# The password is never prompted for: a gate that stops to ask a question in CI is a
# gate that hangs until the job times out.

: "${PGHOST:=127.0.0.1}"; export PGHOST
: "${PGUSER:=postgres}"; export PGUSER

if ! command -v psql >/dev/null 2>&1; then
  echo "CANNOT RUN: psql is not on PATH, so this gate has nothing to test against" >&2
  exit 2
fi

if ! psql -w -q -At -c 'select 1' >/dev/null 2>&1; then
  echo "CANNOT RUN: no database at ${PGHOST}:${PGPORT:-5432} as ${PGUSER}" >&2
  echo "             set PGHOST/PGUSER/PGPASSWORD, or start the local stack" >&2
  echo "             (HOME=/tmp/caddyhome sh /downloads/stack/ensure.sh)." >&2
  echo "             This is a refusal, not a pass." >&2
  exit 2
fi

# A database that answers but is not the suite's would let a "nothing is wrong" test
# pass on an empty schema. ns_apply_op is the one function every install has.
require_suite_schema() {
  if [ "$(psql -w -qtA -c "select count(*) from pg_proc where pronamespace='public'::regnamespace and proname='ns_apply_op'" 2>/dev/null)" != "1" ]; then
    echo "CANNOT RUN: the database at ${PGHOST} has no ns_apply_op, so it is not a noor-suite schema" >&2
    echo "             A test that finds nothing wrong in the wrong database is not a pass." >&2
    exit 2
  fi
}

# The gates that build their own database do not need one to exist first — they need the
# dump and the migrations, which is what they build from. Checking the default database
# instead refused in CI, where the service container's `postgres` is empty: the gate said
# CANNOT RUN on a runner that could run it perfectly well, and a red workflow on a branch
# about to become main is the one signal nobody should have to argue with.
require_suite_dump() {
  for f in docs/supabase-schema.sql deploy/db/10-supabase-compat.sql; do
    if [ ! -f "$f" ]; then
      echo "CANNOT RUN: $f is missing, so there is nothing to build a database from" >&2
      exit 2
    fi
  done
  if ! grep -q "ns_apply_op" docs/supabase-schema.sql; then
    echo "CANNOT RUN: docs/supabase-schema.sql has no ns_apply_op, so it is not the suite's dump" >&2
    exit 2
  fi
}
