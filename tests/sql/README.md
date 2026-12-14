# The SQL gates

A gate that passes on the machine you develop on is a claim about that machine until it has
run where it ships. Two gates in this directory were green for weeks and red the first time
they ran in CI, because the psql client there prints one result per statement for a
multi-statement `-c` while the older client prints only the last: the gate parsed two lines as
JSON and died. Nothing about the schema was wrong. That is the sentence to remember.

## Running them

    PGHOST=127.0.0.1 PGUSER=postgres sh tests/sql/all.sh

`all.sh` runs every gate in this directory, one verdict per gate, and fails the sweep when a
gate could not run. There is no list to keep in step: a new gate is in the sweep by existing,
and CI calls `all.sh` rather than naming gates.

Each gate sources `_preflight.sh` (which refuses with exit 2 when there is no database or no
schema, rather than reporting a pass) and `_checks.sh` (the failure flag, the `check` helper
and `finish`, which always prints the summary and exits with the verdict).

## Setting a request's claims

    AS="do \$\$ begin perform set_config('request.jwt.claim.sub', '$USR', false); end \$\$;"
    $PSQL -c "$AS select public.ns_something()::text"

The `DO` block prints nothing, so the statement the gate parses is the only output on any
client. Do not write `-c "select set_config(...); select ..."`: the number of result lines
then depends on the psql version, which is how a gate passes locally and fails in the build.

A row policy needs both halves: the claims *and* `set role authenticated`. The session that
runs these gates is the database owner, and an owner (and any superuser) is not subject to row
policies, so a policy test without the role switch proves nothing. `rls-policies.sh` does it
correctly, and also asserts the vacuous version so a reader can see why the switch matters.
