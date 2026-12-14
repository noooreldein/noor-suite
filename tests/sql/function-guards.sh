#!/bin/sh
# Every function that takes a company id must either check the caller belongs to
# that company, or be unreachable from the API.
#
#   PGHOST=... PGUSER=... sh tests/sql/function-guards.sh
#
# A SECURITY DEFINER function runs as its owner and bypasses the table policies,
# so a function that takes a company id without checking is a door around the
# cross-company guarantee. This fails the build if one appears.
set -eu

. "$(dirname "$0")/_preflight.sh"
# A database with no schema has no functions to check, and reporting OK over it is the exact
# failure this gate exists to prevent.
require_suite_schema
n=$(psql -qtA -v ON_ERROR_STOP=1 <<'SQL'
WITH fn AS (
  SELECT p.oid, p.proname, pg_get_function_identity_arguments(p.oid) AS args,
         p.prosrc,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') OR
         has_function_privilege('anon', p.oid, 'EXECUTE') AS reachable
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.prosecdef                       -- only a definer function bypasses the policies
    AND pg_get_function_identity_arguments(p.oid) ~* '(^|, )p?_?org(_id)? '
), bad AS (
  SELECT proname, args,
         CASE WHEN NOT reachable THEN 'reachable from the API? no — but no check either'
              ELSE 'reachable from the API with an unchecked company id' END AS why
  FROM fn
  WHERE prosrc !~* 'ns_my_orgs|ns_orgs_with_roles|ns_member\(|auth\.uid\(\)'
    AND reachable
)
SELECT count(*) FROM bad;
SQL
)
# The second shape: a function that never takes a company id but reaches into every company
# anyway. ns_run_reminders took a *date*, walked every company's open invoices and wrote
# reminders for each, and the first check below walked straight past it because it looks for
# an argument named p_org. The question is not "does it take an org id" but "does it touch
# org-scoped rows without checking who is asking".
n2=$(psql -qtA -v ON_ERROR_STOP=1 <<'SQL'
WITH fn AS (
  SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.prosrc,
         has_function_privilege('authenticated', p.oid, 'EXECUTE') OR
         has_function_privilege('anon', p.oid, 'EXECUTE') AS reachable
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.prosecdef
    AND p.prorettype <> 'trigger'::regtype      -- a trigger cannot be called through the API
    AND p.proname NOT LIKE 'ns_share_%'         -- the share token is the authorization
)
SELECT count(*) FROM fn
WHERE reachable
  AND prosrc ~* 'from public\.ns_|insert into public\.ns_|update public\.ns_'
  AND prosrc ~* 'org_id'
  AND prosrc !~* 'ns_my_orgs|ns_orgs_with_roles|ns_member\(|auth\.uid\(\)';
SQL
)
if [ "$n2" != "0" ]; then
  echo "function-guards: FAILED — $n2 function(s) reach org-scoped rows, run as their owner, and are reachable from the API without checking who is asking" >&2
  psql -qtA -c "WITH fn AS (
    SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.prosrc,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE') AS reachable
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname='public' AND p.prosecdef AND p.prorettype <> 'trigger'::regtype AND p.proname NOT LIKE 'ns_share_%')
  SELECT proname || ' ' || args FROM fn
  WHERE reachable AND prosrc ~* 'from public\.ns_|insert into public\.ns_|update public\.ns_'
    AND prosrc ~* 'org_id' AND prosrc !~* 'ns_my_orgs|ns_orgs_with_roles|ns_member\(|auth\.uid\(\)'" >&2
  exit 1
fi

if [ "$n" != "0" ]; then
  echo "function-guards: FAILED — $n function(s) take a company id, run as their owner, and are reachable from the API without checking membership" >&2
  psql -qtA -c "SELECT p.proname || ' ' || pg_get_function_identity_arguments(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.prosecdef AND pg_get_function_identity_arguments(p.oid) ~* '(^|, )p?_?org(_id)? '
      AND p.prosrc !~* 'ns_my_orgs|ns_orgs_with_roles|ns_member\(|auth\.uid\(\)'
      AND (has_function_privilege('authenticated',p.oid,'EXECUTE') OR has_function_privilege('anon',p.oid,'EXECUTE'))" >&2
  exit 1
fi
echo "function-guards: OK — every definer function that takes a company id checks membership or is not reachable"


# The third shape, and the one that matters for the future: a definer function that takes a
# company id and does not check membership, whether or not it is granted today. "Nobody granted
# it" is not a property of the function — one `GRANT ... ON ALL FUNCTIONS` and it is a door.
ungranted=$(psql -qtA -v ON_ERROR_STOP=1 <<'SQL'
WITH fn AS (
  SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.prosrc
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.prosecdef
    AND p.prorettype <> 'trigger'::regtype
    AND p.proname NOT LIKE 'ns_share_%'
    AND pg_get_function_identity_arguments(p.oid) ~* '(^|, )p?_?org(_id)? '
)
SELECT count(*) FROM fn
WHERE prosrc !~* 'ns_my_orgs|ns_orgs_with_roles|ns_member\(|auth\.uid\(\)';
SQL
)
if [ "$ungranted" != "0" ]; then
  echo "function-guards: FAILED — $ungranted function(s) take a company id, run as their owner, and never check membership (granted or not)" >&2
  psql -qtA -c "SELECT p.proname || ' ' || pg_get_function_identity_arguments(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.prosecdef AND p.prorettype <> 'trigger'::regtype AND p.proname NOT LIKE 'ns_share_%'
      AND pg_get_function_identity_arguments(p.oid) ~* '(^|, )p?_?org(_id)? '
      AND p.prosrc !~* 'ns_my_orgs|ns_orgs_with_roles|ns_member\(|auth\.uid\(\)'" >&2
  exit 1
fi
