#!/bin/sh
# Does every column that names a row in another table hold the same type as that
# row's id?
#
#   PGDATABASE=... sh tests/sql/reference-types.sh
#
# Two columns in this schema already disagreed and nobody noticed until a write
# failed in production-shaped conditions: ns_analysis_runs.project_id was text
# against ns_projects.id uuid (every blueprint save came back 42883, from a guard
# that compared `p.id::text = NEW.project_id` and was right for one table and
# wrong for the other), and ns_invoice_reminders.invoice_id was uuid against
# ns_invoices.id text (the first reminder the scheduler writes would have failed).
# A reference whose two ends disagree does not fail at migration time. It fails at
# the moment a customer writes the row, which is the worst time to find out.
#
# Run this against a database built from the dump plus every migration — that is
# the schema a customer gets, not the one in anybody's head.
set -eu

. "$(dirname "$0")/_preflight.sh"
: "${PGDATABASE:?set PGDATABASE to the database built from the dump and the migrations}"

echo "reference-types: every *_id column against the id of the table it names"

BAD=$(psql -qtA -v ON_ERROR_STOP=1 <<'SQL'
WITH pairs AS (
  SELECT c.table_name || '.' || c.column_name AS col,
         c.data_type AS col_type, p.table_name || '.id' AS ref, p.data_type AS ref_type
  FROM information_schema.columns c
  JOIN information_schema.columns p
    ON p.table_schema = 'public'
   AND p.column_name = 'id'
   AND p.table_name LIKE 'ns\_%'
   AND p.table_name IN (
         'ns_' || regexp_replace(c.column_name, '_id$', '') || 's',
         'ns_' || regexp_replace(c.column_name, '_id$', ''))
  WHERE c.table_schema = 'public'
    AND c.table_name LIKE 'ns\_%'
    AND c.column_name LIKE '%\_id'
    -- the auth and tenancy columns are compared by row security, not by a join
    AND c.column_name NOT IN ('org_id', 'user_id', 'created_by_user_id', 'owner_user_id',
                              'sent_by_user_id', 'approved_by_user_id', 'decided_by_user_id')
    AND c.data_type <> p.data_type
),
-- The one pair allowed to disagree, and only while its guard is there to absorb
-- it: ns_analysis_runs.project_id stays text because the app PATCHes it as a
-- JSON string and a uuid column rejects that with 42804, so the guard from 034
-- compares both sides as text instead. If that function ever loses the cast,
-- this exception stops applying and the check fails.
allowed AS (
  SELECT 'ns_analysis_runs.project_id' AS col
  WHERE EXISTS (
    SELECT 1 FROM pg_proc pr
    WHERE pr.proname = 'ns_analysis_project_guard'
      AND pr.prosrc LIKE '%project_id::text%'
  )
)
SELECT col || ' is ' || col_type || ' but ' || ref || ' is ' || ref_type
FROM pairs
WHERE col NOT IN (SELECT col FROM allowed)
ORDER BY 1;
SQL
)

if [ -n "$BAD" ]; then
  echo "reference-types: FAILED — a column and the id it names disagree on type:" >&2
  echo "$BAD" >&2
  echo "" >&2
  echo "Either the column follows the id, or a guard absorbs the difference and says so in its comment." >&2
  exit 1
fi
echo "reference-types: OK — no reference column disagrees with the id it names"

# The app's own row maps, checked against the same schema: a PORTED collection in
# src/lib/backend.ts must not write or read a column the merged tables do not have.
psql -qtA -v ON_ERROR_STOP=1 -c "
  SELECT table_name || '.' || column_name FROM information_schema.columns
  WHERE table_schema = 'public' ORDER BY 1" > /tmp/ref_cols.txt
node tests/sql/row-maps.mjs /tmp/ref_cols.txt
