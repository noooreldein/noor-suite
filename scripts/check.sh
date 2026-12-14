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

# The tip this run measured. A green with no tip in it is a claim about a tree nobody can name:
# "check.sh = 9 passed" was true at 10c88a1 and false at the tip, and nothing in the output said
# which one it meant. The dirty marker matters as much, because a green over uncommitted work is
# a claim about a tree that is not in the history yet.
TIP=$(git rev-parse --short HEAD 2>/dev/null || echo 'no-git')
git diff --quiet 2>/dev/null || TIP="$TIP+dirty"
echo "check: tip $TIP"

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
# A gate that runs only on the machine it was written on is the third way a check can be fiction,
# after testing the wrong thing and being run by nobody: three browser gates imported puppeteer-core
# and it was in neither package.json nor the lockfile, so they ran here and could not run in CI.
gate "imports-declared"     node scripts/imports-declared.mjs
gate "imports-selftest"     sh tests/imports-declared-selftest.sh
# ---- preconditions this script makes itself ---------------------------------
# Two gates used to depend on how the caller ran the script: bundle-mode read VITE_PUBLIC_DEMO
# out of the environment, and surface-audit needed a server that someone else had started. So
# one invocation covered ten gates and a different invocation covered the other ten, and both
# printed a green. A suite that reports a total it did not test is the defect one layer up from
# a gate that ran none of its directory, so both preconditions are created here: the build
# declares its own mode, and the audit gets a server this script starts and shuts down.
if [ -n "${VITE_SUPABASE_URL:-}" ] && [ -n "${VITE_SUPABASE_ANON_KEY:-}" ]; then
  echo "  bundle: live build against $VITE_SUPABASE_URL"
else
  export VITE_PUBLIC_DEMO=1
  echo "  bundle: demo build — VITE_PUBLIC_DEMO=1 set by this script"
fi
gate "build"                npx vite build
gate "bundle-mode"          sh scripts/check-bundle-mode.sh

VITE_PID=""
SURFACE_MODE=""
SURFACE_BLOCKED=0
if [ -n "${SURFACE_AUDIT_BASE:-}" ]; then
  # naming a base is a deliberate choice: audit that one, and say so in the summary
  BASE=$SURFACE_AUDIT_BASE
  SURFACE_MODE="the server you named, $BASE"
  echo "  surface: auditing the server you named at $BASE"
elif curl -sf -o /dev/null http://localhost:5199/ 2>/dev/null; then
  # Something is already on the port and this script did not start it. Adopting it is how a
  # harness ends up auditing a tree nobody chose - the same substitution as a gate that passes
  # because it never ran. Refuse, and say what to do about it.
  BASE=http://localhost:5199/
  SURFACE_BLOCKED=1
  SURFACE_MODE="nothing (a stranger was already on $BASE)"
  CANNOT=$((CANNOT + 1))
  failed_names="$failed_names surface-audit keyboard-audit affordance-audit"
  printf 'CANNOT RUN  %-22s %s\n' "surface-audit" "something is already listening on $BASE that this script did not start — stop it, or pass SURFACE_AUDIT_BASE=http://... to audit that server deliberately"
else
  BASE=http://localhost:5199/
  SURFACE_MODE="a server it started at $BASE"
  echo "  surface: starting its own dev server at $BASE for the audit"
  npx vite --port 5199 --strictPort > /tmp/check-surface.log 2>&1 &
  VITE_PID=$!
  for _i in $(seq 1 40); do sleep 1; curl -sf -o /dev/null "$BASE" 2>/dev/null && break; done
  if ! curl -sf -o /dev/null "$BASE" 2>/dev/null; then
    echo "  surface: the dev server never answered; the browser gates below will report CANNOT RUN"
  fi
fi
# npx runs the server through two more processes (npm exec → sh → node), so killing the wrapper
# leaves vite holding the port: the next run would find a stranger's server and audit that
# instead of the build it just made. The pattern is safe to sweep because this branch only runs
# when the port was free before the script took it.
cleanup() {
  [ -n "$VITE_PID" ] || return 0
  kill "$VITE_PID" 2>/dev/null
  pkill -f "vite --port 5199" 2>/dev/null
  wait "$VITE_PID" 2>/dev/null
}
trap cleanup EXIT INT TERM
# A browser gate that cannot reach the app is not a failing gate, and printing it as one teaches
# everyone to push through red. Two things are needed for that distinction to mean anything:
# the harness waits for its own server instead of assuming a fixed sleep was enough, and it says
# CANNOT RUN - not FAIL - when the server is gone, retrying once because a dev server dying
# mid-run is a transient and a tree that breaks the audit is not.
answers() { curl -sf -o /dev/null "$BASE" 2>/dev/null; }
wait_for_server() {
  for _i in $(seq 1 20); do answers && return 0; sleep 1; done
  return 1
}
browser_gate() { # browser_gate <name> <script>
  if ! wait_for_server; then
    echo "  $1: the server stopped answering, restarting it once"
    [ -n "$VITE_PID" ] && kill "$VITE_PID" 2>/dev/null
    pkill -f "vite --port 5199" 2>/dev/null
    npx vite --port 5199 --strictPort > /tmp/check-surface.log 2>&1 &
    VITE_PID=$!
    if ! wait_for_server; then
      CANNOT=$((CANNOT + 1))
      failed_names="$failed_names $1"
      printf 'CANNOT RUN  %-22s %s\n' "$1" "the app did not answer at $BASE after a restart — this gate did not run"
      return 0
    fi
  fi
  gate "$1" node "$2" "$BASE"
}
if [ "$SURFACE_BLOCKED" -eq 0 ]; then
  browser_gate "surface-audit"    scripts/surface-audit.mjs
  # the keyboard walk needs the same running app. It reloads each route so Tab starts at the top
  # of the document, which is why it takes a couple of minutes - the alternative is a green
  # measured from wherever the last click left focus.
  browser_gate "keyboard-audit"   scripts/keyboard-audit.mjs
  # overflow, a filled destructive control in a row, and a field that clips its own value - the
  # three things a browser has to measure, on every route at 1440, 1366 and 1280. It runs its own
  # self-test first: the filled danger probe has to be flagged and the quiet one left alone, or it
  # refuses to report a green.
  browser_gate "affordance-audit" scripts/affordance-audit.mjs
else
  printf 'CANNOT RUN  %-22s %s\n' "keyboard-audit" "no server this script started, and the one on the port is not its own"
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
  echo "check: FAILED at $TIP — $ran gate(s) run, $failed failed, $CANNOT could not run:$failed_names; surface: $SURFACE_MODE"
  [ "$CANNOT" -ne 0 ] && echo "  a gate that could not run is not a pass: read the CANNOT RUN line above for what it needs"
  exit 1
fi
if [ "$skipped" -ne 0 ]; then
  echo "check: all $ran gate(s) passed at $TIP, $skipped skipped (see the SKIP line); surface: $SURFACE_MODE"
else
  echo "check: all $ran gate(s) passed at $TIP; surface: $SURFACE_MODE"
fi
