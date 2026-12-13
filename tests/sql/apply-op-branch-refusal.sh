#!/bin/sh
# A branch must not be writable through the operation engine.
#
# ns_apply_op writes whatever collection name it is given into the table with that
# name, in the JSONB shape (id, user_id, org_id, data). A branch would therefore
# land in ns_branches, the archive the app does not read, whose ids are
# org-prefixed — while the app's branch table is ns_op_branches. Nothing sends a
# branch through an operation today, so this was a trap; this test makes sure it
# stays a closed one, and that the engine still writes what it should.
set -eu

. "$(dirname "$0")/_preflight.sh"
: "${PGHOST:=127.0.0.1}"; export PGHOST
: "${PGUSER:=postgres}"; export PGUSER
: "${PGPASSWORD:=postgres}"; export PGPASSWORD
: "${PGDATABASE:=postgres}"; export PGDATABASE
export PGOPTIONS='-c jit=off'

ORG=org_opbranch
USR=33333333-4444-5555-6666-777777777777

q() { psql -qtA -v ON_ERROR_STOP=1 -c "$1"; }

out=$(psql -qtA -v ON_ERROR_STOP=0 <<SQL 2>&1
BEGIN;
INSERT INTO public.ns_orgs (id, name, owner_id) VALUES ('$ORG', 'شركة اختبار', '$USR');
INSERT INTO public.ns_members (id, org_id, user_id, role) VALUES (gen_random_uuid(), '$ORG', '$USR', 'owner');
SET LOCAL request.jwt.claims = '{"sub":"$USR","role":"authenticated"}';

-- 1. a branch through the engine is refused, not written into the archive
SELECT 'branch_op=' || public.ns_apply_op(jsonb_build_object(
  'orgId', '$ORG', 'opId', 'op_branch_probe',
  'upserts', jsonb_build_array(jsonb_build_object('t', 'ns_branches',
    'e', jsonb_build_object('id', 'brn_op_probe', 'name', 'فرع')))))::text;
SELECT 'archive_rows=' || (SELECT count(*) FROM public.ns_branches WHERE id = 'brn_op_probe');
SELECT 'typed_rows=' || (SELECT count(*) FROM public.ns_op_branches WHERE id = 'brn_op_probe');

-- 2. the same engine still writes a collection it should
SELECT 'notice_op=' || public.ns_apply_op(jsonb_build_object(
  'orgId', '$ORG', 'opId', 'op_notice_probe',
  'upserts', jsonb_build_array(jsonb_build_object('t', 'ns_notifications',
    'e', jsonb_build_object('id', 'ntf_op_probe', 'title', 'تنبيه', 'body', 'نص', 'read', false)))))::text;
SELECT 'notice_rows=' || (SELECT count(*) FROM public.ns_notifications WHERE id = 'ntf_op_probe');
ROLLBACK;
SQL
)

fail=0
check() { echo "$out" | grep -q "$1" || { echo "apply-op-branch-refusal: FAILED — $2"; fail=1; }; }
check '"code": "forbidden_table"'  'an operation carrying a branch was not refused'
check '^archive_rows=0$'           'a branch was written into the JSONB archive'
check '^typed_rows=0$'             'a branch was written into the typed table by the operation engine'
check '"ok": true'                 'the engine no longer writes a collection it should'
check '^notice_rows=1$'            'the control row was not written'

left=$(q "SELECT (SELECT count(*) FROM public.ns_notifications WHERE org_id='$ORG') + (SELECT count(*) FROM public.ns_ops WHERE org_id='$ORG') + (SELECT count(*) FROM public.ns_orgs WHERE id='$ORG');")
[ "$left" = "0" ] || { echo "apply-op-branch-refusal: FAILED — $left probe rows survived the rollback"; fail=1; }

[ "$fail" = "0" ] && echo "apply-op-branch-refusal: OK — a branch cannot be written through the operation engine, and the engine still works"
exit "$fail"
