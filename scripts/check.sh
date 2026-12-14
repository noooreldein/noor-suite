#!/bin/sh
# Everything that can be checked locally, in one command.
#
#   sh scripts/check.sh            run every gate
#   sh scripts/check.sh --fast     skip the SQL gates (they need a database)
#
# Why this exists: forty-eight scripts, ten workflows, and no single command that ran the lot —
# so the state of the tree could only be learned by reading six YAML files, and a gate that lives
# in one workflow is invisible to whoever runs the others. A gate nobody runs is a comment with a
# shebang.
#
# Two rules, both learned the hard way:
#   * "did not run" and "passed" must never look the same. A missing database is a refusal, not a
#     green tick, so the SQL sweep fails rather than skipping.
#   * the summary is the product. Each gate prints one line, and the last line says how many ran
#     and how many failed, so a reader needs no history to know where the tree stands.
set -u
cd "$(dirname "$0")/.."

FAST=0
[ "${1:-}" = "--fast" ] && FAST=1

ran=0
failed=0
skipped=0
failed_names=""
CANNOT=0

gate() { # $1 = name, rest = command
  name=$1; shift
  ran=$((ran + 1))
  if out=$("$@" 2>&1); then
    printf 'PASS  %-26s %s\n' "$name" "$(printf '%s' "$out" | tail -1 | cut -c1-88)"
  else
    rc=$?
    if [ "$rc" -eq 2 ]; then
      CANNOT=$((CANNOT + 1))
      printf 'CANNOT RUN  %-22s %s\n' "$name" "$(printf '%s' "$out" | tail -1 | cut -c1-88)"
    else
      failed=$((failed + 1))
      failed_names="$failed_names $name"
      printf 'FAIL  %-26s %s\n' "$name" "$(printf '%s' "$out" | grep -E 'FAIL|Error|error' | head -1 | cut -c1-88)"
    fi
  fi
}

echo "== types and unit tests"
gate "tsc --noEmit"         npx tsc --noEmit
gate "vitest"               npx vitest run

echo
echo "== design and language gates"
gate "design-gate"          node scripts/design-gate.mjs
gate "design-gate-selftest" sh tests/design-gate-selftest.sh
gate "dash-after-number"    node scripts/dash-after-number.mjs
gate "dash-selftest"        sh tests/dash-after-number-selftest.sh
gate "tokens-hash"          node scripts/tokens-hash.mjs
gate "workflow-filter"      node scripts/workflow-filter-gate.mjs
# the bundle gate reads a build artefact, not the tree: without one there is nothing to inspect,
# and saying so is not the same as passing it
if [ -d dist ]; then
  gate "bundle-mode"        sh scripts/check-bundle-mode.sh
else
  printf 'SKIP  %-26s %s\n' "bundle-mode" "no dist/ to inspect — build first (VITE_PUBLIC_DEMO=1 npx vite build)"
  skipped=1
fi

# the surface audit needs a running app; without one it says so rather than passing
if [ -n "${SURFACE_AUDIT_BASE:-}" ]; then
  gate "surface-audit"     node scripts/surface-audit.mjs "$SURFACE_AUDIT_BASE"
else
  printf 'SKIP  %-26s %s\n' "surface-audit" "no running app — SURFACE_AUDIT_BASE=http://localhost:5199/ sh scripts/check.sh"
  skipped=1
fi

echo
if [ "$FAST" -eq 1 ]; then
  echo "== sql gates: skipped (--fast)"
else
  echo "== sql gates (need a reachable database)"
  gate "sql gates"            sh tests/sql/all.sh
fi

echo
if [ "$failed" -ne 0 ] || [ "$CANNOT" -ne 0 ]; then
  echo "check: FAILED — $ran gate(s) run, $failed failed, $CANNOT could not run:$failed_names"
  [ "$CANNOT" -ne 0 ] && echo "  a gate that could not run is not a pass: set PGHOST/PGUSER/PGPASSWORD, or start the local stack"
  exit 1
fi
if [ "$skipped" -ne 0 ]; then
  echo "check: all $ran gate(s) passed, $skipped skipped (see the SKIP line)"
else
  echo "check: all $ran gate(s) passed"
fi
