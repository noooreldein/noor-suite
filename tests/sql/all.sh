#!/bin/sh
# Every gate in this directory, run, in one command.
#
#   PGHOST=... PGUSER=... sh tests/sql/all.sh
#
# Why this exists: the workflow that runs these gates carried a hand-kept list of them, and
# it drifted. Ten of the twenty-seven gates — vat.sh, null-org.sh, audit-log.sh,
# record-history.sh, collection.sh, ai-budget.sh, dashboard-profit.sh, partial-receipt.sh,
# po-lock.sh, purchase-return.sh — were never run by any workflow, so they were green in a
# terminal and absent from the build. A gate nobody runs is a comment with a shebang.
#
# So the list is the directory. A new gate is picked up by existing here, and there is no
# second place to remember to update. Gates that build their own database ignore
# PGDATABASE; the ones that inspect a whole schema get one built here first.
#
# A gate that cannot run — no database, no dump, missing tool — is reported as CANNOT RUN
# and fails the sweep. "It did not run" and "it passed" must never look the same.
set -u

DIR=$(dirname "$0")
cd "$DIR/.." && cd ..

fail=0
passed=0
cannot=0
failed_gates=""

for f in tests/sql/*.sh; do
  name=$(basename "$f")
  case "$name" in
    _*|all.sh) continue ;;
  esac

  out=$(sh "$f" 2>&1)
  rc=$?
  if [ "$rc" -eq 0 ]; then
    passed=$((passed + 1))
    printf 'PASS  %s\n' "$name"
  elif [ "$rc" -eq 2 ]; then
    cannot=$((cannot + 1))
    failed_gates="$failed_gates $name"
    printf 'CANNOT RUN  %s\n' "$name"
    printf '%s\n' "$out" | tail -3 | sed 's/^/            /'
  else
    fail=$((fail + 1))
    failed_gates="$failed_gates $name"
    printf 'FAIL  %s\n' "$name"
    # Why it failed, not only that it did: the checks it failed, and the last lines of its
    # own output — a psql error is the difference between "the gate is wrong" and "the
    # database refused something" and the reader should not have to run it again to find out.
    printf '%s\n' "$out" | grep -E '^(FAIL|CANNOT)' | head -5 | sed 's/^/            /'
    printf '%s\n' "$out" | tail -6 | sed 's/^/            | /'
  fi
done

echo
if [ "$fail" -ne 0 ] || [ "$cannot" -ne 0 ]; then
  echo "sql gates: FAILED — $passed passed, $fail failed, $cannot could not run:$failed_gates" >&2
  exit 1
fi
echo "sql gates: all $passed passed"
