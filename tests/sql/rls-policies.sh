#!/bin/sh
# A row policy is only proved by a session the policy applies to.
#
#   PGHOST=... PGUSER=... sh tests/sql/rls-policies.sh
#
# The lesson this encodes, from the restaurant: the test session here is the database
# owner, and an owner bypasses row policies. A test that sets JWT claims and expects
# nothing back passes whether or not the policy exists, because it was never subject to it.
# FORCE ROW LEVEL SECURITY does not save it either: FORCE binds the table's owner, and a
# superuser is not bound by policies at all, which is who runs these gates in CI.
#
# So every assertion below runs as `authenticated` after `set role`, and the gate also
# asserts the vacuous version of the same query sees both companies' rows — so that a
# reader can see the role switch is what makes the rest mean anything.
#
# One more trap, found while writing this: dropping the read policy leaves every "sees
# nothing" assertion passing, because a table with row security on and no policy returns no
# rows at all. The check that catches a missing policy is the positive one — a member sees
# their own company's invoice — which is why it is here and why it is the first assertion
# after the vacuity. Watched red: with ns_invoice_docs_read dropped, "a member reads
# exactly their own company's invoices" fails with 0 rows.
set -eu

. "$(dirname "$0")/_preflight.sh"
require_suite_dump
. "$(dirname "$0")/_checks.sh"

DB=rls_policies
cleanup() { psql -q -d postgres -c "drop database if exists $DB" >/dev/null 2>&1 || true; }
trap cleanup EXIT

psql -q -c "drop database if exists $DB" -c "create database $DB"
PSQL="psql -q -v ON_ERROR_STOP=1 -At -d $DB"
$PSQL >/dev/null <<'SQL'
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
$PSQL -f deploy/db/10-supabase-compat.sql >/dev/null
$PSQL -f docs/supabase-schema.sql >/dev/null

A=11111111-1111-1111-1111-111111111111
B=22222222-2222-2222-2222-222222222222
$PSQL >/dev/null <<SQL
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES ('org_rls_a','شركة أ','$A'), ('org_rls_b','شركة ب','$B');
INSERT INTO public.ns_members (id, org_id, user_id, role) VALUES
  ('mem_a','org_rls_a','$A','owner'), ('mem_b','org_rls_b','$B','owner');
INSERT INTO public.ns_invoice_docs (id, org_id, kind, doc_date, subtotal, vat, total, collected, status) VALUES
  ('inv_a','org_rls_a','sale','2026-11-05',1000,140,1140,0,'unpaid'),
  ('inv_b','org_rls_b','sale','2026-11-05',2000,280,2280,0,'unpaid');
SQL

# one session, as the signed-in role, with the claims a request carries
as_a() {
  $PSQL 2>&1 <<SQL
set role authenticated;
do \$\$ begin perform set_config('request.jwt.claims', '{"sub":"$A","role":"authenticated"}', false); end \$\$;
$1
SQL
}

# 1. the vacuity, stated: the owner session sees both companies, which is why the role
#    switch above is what the rest of this gate rests on
owner_sees=$($PSQL -c "select count(*) from public.ns_invoice_docs")
[ "$owner_sees" = "2" ] && check 0 "the owner session sees both companies' invoices — the role switch is what the next checks rest on" \
                       || check 1 "the owner session bypasses the policies as expected (saw $owner_sees)"

# 2. a member sees their own company's rows and nothing else
own=$(as_a "select count(*) from public.ns_invoice_docs;")
[ "$own" = "1" ] && check 0 "as authenticated, a member reads exactly their own company's invoices" \
                 || check 1 "as authenticated, a member reads exactly their own company's invoices (saw $own)"

other=$(as_a "select count(*) from public.ns_invoice_docs where org_id = 'org_rls_b';")
[ "$other" = "0" ] && check 0 "and cannot read another company's invoice by naming it" \
                   || check 1 "and cannot read another company's invoice by naming it (saw $other)"

# 3. writing across companies is refused by the policy, not by the app
upd=$(as_a "update public.ns_invoice_docs set note = 'x' where org_id = 'org_rls_b' returning 1;")
[ -z "$upd" ] && check 0 "and cannot update another company's row" \
              || check 1 "and cannot update another company's row ($upd)"

as_a "insert into public.ns_invoice_docs (id, org_id, kind, subtotal, vat, total) values ('inv_x','org_rls_b','sale',1,0,1);" >/dev/null 2>&1 || true
written=$($PSQL -c "select count(*) from public.ns_invoice_docs where id = 'inv_x'")
[ "$written" = "0" ] && check 0 "and an insert into another company writes nothing" \
                    || check 1 "and an insert into another company writes nothing ($written row(s) landed)"

# 4. a signed-in user with no membership sees nothing at all
none=$($PSQL 2>&1 <<SQL
set role authenticated;
do \$\$ begin perform set_config('request.jwt.claims', '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}', false); end \$\$;
select count(*) from public.ns_invoice_docs;
SQL
)
[ "$(echo "$none" | tail -1)" = "0" ] && check 0 "a signed-in user with no company reads no invoices" \
                                      || check 1 "a signed-in user with no company reads no invoices ($none)"

# 5. the journal is scoped the same way, since it is the table the money reports read
j=$($PSQL >/dev/null 2>&1 <<SQL
insert into public.ns_journal_entries (id, org_id, entry_date, note, source) values
  ('j_a','org_rls_a','2026-11-05','قيد','manual'), ('j_b','org_rls_b','2026-11-05','قيد','manual');
SQL
)
as_a "select count(*) from public.ns_journal_entries;" > /tmp/rls_j.txt 2>&1
[ "$(tail -1 /tmp/rls_j.txt)" = "1" ] && check 0 "the journal is scoped by the same policy — a member reads one entry, not two" \
                                     || check 1 "the journal is scoped by the same policy ($(tail -1 /tmp/rls_j.txt))"

finish "rls-policies" "row policies are proved from a session they apply to"
