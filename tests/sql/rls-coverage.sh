#!/bin/sh
# Does every tenant table actually have a row policy, and is every guest-callable function
# named on purpose?
#
#   PGHOST=... PGUSER=... PGDATABASE=... sh tests/sql/rls-coverage.sh
#
# Why this exists, next to rls-policies.sh and table-grants.sh: those two prove that the
# policies which exist are correct and reachable. Neither notices a table that has *no*
# policy at all, because both start from `pg_policies`. A tenant table with row security on
# and no policy returns nothing to the app - which reads as guarded in review and behaves as
# an outage - and a tenant table with security off is not covered by any gate in this
# directory. The restaurant found this pair; this is the same shape, one table over.
#
# Four assertions, each one a fault that would otherwise be invisible:
#
#   security   every table in public has row security enabled. A table without it is a table
#              every signed-in user reads in full.
#   policy     every table in public has at least one policy, unless it is named in
#              rls-internal-tables.txt with a reason. Those tables are reached only through
#              SECURITY DEFINER functions; nothing in the app selects from them.
#
#              The rule is every table, not every table with org_id. A rule keyed on org_id
#              guards the tables that happen to be shaped the way we expect, and the tables that
#              hurt are the ones shaped unexpectedly - a settings table, a join table, whatever
#              the next person adds at 2am without thinking about tenancy. Both shapes pass
#              today; the wider rule is the one that keeps passing.
#   definer    every SECURITY DEFINER function pins search_path. A definer function without
#              it resolves names against the caller's search_path, which is how a definer
#              function becomes a way to run someone else's code with the owner's rights.
#   guest      every non-trigger function executable by `anon` is named in
#              rls-anon-allowlist.txt with a reason. Functions are executable by PUBLIC by
#              default, so "nobody granted anon this" is not the same as "anon cannot call it".
#
# The counts are printed whether the gate passes or fails: "82 tables, all guarded" is the
# fact a reader wants, and a gate that only speaks when it fails leaves the coverage unknown.
#
# One thing this gate taught, worth keeping next to it: migration 079's revokes live at the END
# of docs/supabase-schema.sql, and they have to. The dump's own `GRANT ALL ... TO anon` lines
# come earlier and hand the privilege back through PostgreSQL's PUBLIC default, so a revoke
# placed beside the other grants is silently undone by the grant that follows. The first version
# of that patch did exactly that, and it was only caught because this gate runs against a
# database built from the schema file rather than the one that had been patched by hand.
set -u
. "$(dirname "$0")/_preflight.sh"
require_suite_schema
. "$(dirname "$0")/_checks.sh"

DB=${PGDATABASE:-postgres}
HERE=$(dirname "$0")

count() { psql -w -qtA -d "$DB" -c "$1"; }

TOTAL=$(count "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'")
echo "public tables: $TOTAL"

# 1. row security on every table
NO_RLS=$(count "select coalesce(string_agg(c.relname, ' ' order by c.relname), '')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity")
[ -z "$NO_RLS" ]; check $? "every table in public has row security enabled${NO_RLS:+ (without: $NO_RLS)}"

# 2. a policy on every tenant table, except the named internal ones
WITH_POLICY=$(count "select count(distinct p.tablename) from pg_policies p
  where p.schemaname = 'public'")
INTERNAL=$(grep -v '^#' "$HERE/rls-internal-tables.txt" | awk 'NF' | cut -d'|' -f1 | tr -d ' ' | tr '\n' ' ')
echo "tables with a policy: $WITH_POLICY of $TOTAL, internal by exception: $INTERNAL"

INTERNAL_SQL=$(printf "'%s'," $INTERNAL | sed 's/,$//')
[ -n "$INTERNAL_SQL" ] || INTERNAL_SQL="''"
BARE=$(count "select coalesce(string_agg(c.relname, ' ' order by c.relname), '')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'
    and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)
    and c.relname not in ($INTERNAL_SQL)")
[ -z "$BARE" ]; check $? "every table in public carries a policy${BARE:+ (without: $BARE)}"

# every name in the exception file must still exist and still have no policy: a stale
# exception is how an allowlist grows into a blanket exemption
STALE=""
for t in $INTERNAL; do
  EXISTS=$(count "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname = '$t'")
  HAS=$(count "select count(*) from pg_policies where schemaname = 'public' and tablename = '$t'")
  [ "$EXISTS" -eq 0 ] && STALE="$STALE $t(missing)"
  [ "$HAS" -gt 0 ] && STALE="$STALE $t(has a policy now)"
done
[ -z "$STALE" ]; check $? "every internal-table exception is still needed${STALE:+ (stale:$STALE)}"

# 3. SECURITY DEFINER functions pin search_path
DEFINERS=$(count "select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef")
UNPINNED=$(count "select coalesce(string_agg(p.proname, ' ' order by p.proname), '')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef
    and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')")
echo "security definer functions: $DEFINERS"
[ -z "$UNPINNED" ]; check $? "every SECURITY DEFINER function pins search_path${UNPINNED:+ (without: $UNPINNED)}"

# 4. functions anon can execute, by name, with a reason
ANON=$(count "select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'EXECUTE')
    and pg_get_function_result(p.oid) <> 'trigger'
  order by p.proname")
GUEST=$(grep -v '^#' "$HERE/rls-anon-allowlist.txt" | awk 'NF' | cut -d'|' -f1 | tr -d ' ')
echo "functions anon can execute (not triggers): $(printf '%s\n' $ANON | awk 'NF' | wc -l | tr -d ' ')"
UNLISTED=""
for f in $ANON; do
  case " $(echo $GUEST) " in
    *" $f "*) ;;
    *) UNLISTED="$UNLISTED $f" ;;
  esac
done
[ -z "$UNLISTED" ]; check $? "every function anon can execute is on the guest allowlist${UNLISTED:+ (unlisted:$UNLISTED)}"

# and the allowlist must not name a function that is no longer executable by anon: a reason
# for something that no longer happens is a reason nobody re-reads
STALE_GUEST=""
for f in $GUEST; do
  case " $(echo $ANON) " in
    *" $f "*) ;;
    *) STALE_GUEST="$STALE_GUEST $f" ;;
  esac
done
[ -z "$STALE_GUEST" ]; check $? "every guest allowlist entry still describes a real grant${STALE_GUEST:+ (stale:$STALE_GUEST)}"

finish "rls-coverage" "$TOTAL tables, $WITH_POLICY with a policy, $DEFINERS definer functions"
