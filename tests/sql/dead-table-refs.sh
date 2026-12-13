#!/bin/sh
# Does anything still name a table that stopped taking writes?
#
#   PGHOST=... PGUSER=... sh tests/sql/dead-table-refs.sh
#
# Three defects in one afternoon came from this: a guard checked stock movements
# against ns_products, another checked work orders against ns_partners, a third
# checked deliveries against ns_invoices. All three tables had been replaced by
# typed ones, so the guards checked a table nothing writes: some refused the
# ordinary case, one silently stopped guarding.
#
# The rule: once a collection moves to a typed table, the old table is retired. A
# function may still name it if it also writes it (the port keeps some old rows in
# step on purpose). Any other mention is a stale read, and it fails here rather
# than on a customer's screen.
set -eu


. "$(dirname "$0")/_preflight.sh"
RETIRED="ns_invoices ns_work_orders ns_employees ns_leaves ns_advances ns_partners ns_products"

# ns_apply_op names the tables the client may send in an operation, in a permission
# matrix. That is not a read of the table; it is the role each table requires. The
# entries for retired tables are refused by that same matrix, so they are listed
# here as a decision rather than left as an oversight.
ALLOWED="ns_apply_op"

require_suite_schema

echo "dead-table-refs: functions and triggers naming a retired table"
hits=$(psql -qtA -v ON_ERROR_STOP=1 -v retired="$RETIRED" -v allowed="$ALLOWED" <<'SQL'
WITH retired AS (SELECT unnest(string_to_array(:'retired', ' ')) AS t),
     written AS (
       SELECT r.t FROM retired r
        WHERE EXISTS (
          SELECT 1 FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND (p.prosrc ILIKE '%INSERT INTO public.' || r.t || ' %'
                  OR p.prosrc ILIKE '%INSERT INTO public.' || r.t || '('
                  OR p.prosrc ILIKE '%UPDATE public.' || r.t || ' %')
        )
     ),
     stale AS (
       SELECT p.proname AS name, 'function' AS kind, r.t AS target
         FROM pg_proc p, retired r
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.prosrc LIKE '%' || r.t || '%'
          AND r.t NOT IN (SELECT t FROM written)
          AND p.proname NOT IN (SELECT unnest(string_to_array(:'allowed', ' ')))
       UNION ALL
       SELECT t.tgname, 'trigger', r.t
         FROM pg_trigger t, retired r
        WHERE NOT t.tgisinternal
          AND position(r.t in encode(t.tgargs, 'escape')) > 0
          AND r.t NOT IN (SELECT t FROM written)
     )
SELECT name || ' | ' || kind || ' | ' || target FROM stale ORDER BY target, name;
SQL
)

if [ -n "$hits" ]; then
  echo "$hits" | while IFS= read -r line; do echo "  $line"; done
  echo "dead-table-refs: FAILED — the names above read a table that no longer takes writes" >&2
  exit 1
fi

echo "dead-table-refs: OK — nothing reads a retired table"
