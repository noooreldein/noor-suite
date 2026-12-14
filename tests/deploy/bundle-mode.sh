#!/bin/sh
# Proves the publish gate refuses the state that shipped, and passes the two honest ones.
#
#   sh tests/deploy/bundle-mode.sh
#
# It runs scripts/check-bundle-mode.sh against throwaway bundles rather than a real build,
# because the gate's job is to be wrong in no direction: a check that only ever sees a good
# bundle is a check nobody has seen work.
set -eu
cd "$(dirname "$0")/../.."
GATE=scripts/check-bundle-mode.sh
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

mk() { # mk <dir> <js body>
  mkdir -p "$1/assets"
  printf '%s\n' "$2" > "$1/assets/main-test.js"
}

pass=0; fail=0
expect() { # expect <0|1> <label> <cmd...>
  want=$1; label=$2; shift 2
  if "$@" >/dev/null 2>&1; then got=0; else got=1; fi
  if [ "$got" = "$want" ]; then echo "PASS  $label"; pass=$((pass+1));
  else echo "FAIL  $label (exit $got, wanted $want)"; fail=$((fail+1)); fi
}

mk "$T/demo" 'const demo="نسخة تجريبية — البيانات على جهازك";'
mk "$T/bare" 'const url="http://localhost:54321";'
mk "$T/live" 'const url="https://abc.supabase.co";'

expect 0 "a demo build with the banner passes"      env -u VITE_SUPABASE_URL -u VITE_SUPABASE_ANON_KEY VITE_PUBLIC_DEMO=1 sh $GATE "$T/demo"
expect 1 "a demo build without the banner fails"    env VITE_PUBLIC_DEMO=1 sh $GATE "$T/bare"
expect 1 "a demo build that also points at a server fails" env VITE_PUBLIC_DEMO=1 VITE_SUPABASE_URL=https://abc.supabase.co VITE_SUPABASE_ANON_KEY=k sh $GATE "$T/demo"
expect 1 "no demo flag and no backend fails"        env -u VITE_PUBLIC_DEMO -u VITE_SUPABASE_URL -u VITE_SUPABASE_ANON_KEY sh $GATE "$T/bare"
expect 1 "a backend with no key fails"              env -u VITE_PUBLIC_DEMO VITE_SUPABASE_URL=https://abc.supabase.co sh $GATE "$T/live"
expect 0 "a live build with its host in the bundle passes" env -u VITE_PUBLIC_DEMO VITE_SUPABASE_URL=https://abc.supabase.co VITE_SUPABASE_ANON_KEY=k sh $GATE "$T/live"
expect 1 "a live build whose host is not in the bundle fails" env -u VITE_PUBLIC_DEMO VITE_SUPABASE_URL=https://other.supabase.co VITE_SUPABASE_ANON_KEY=k sh $GATE "$T/live"
expect 1 "a directory with no bundle fails"         env -u VITE_PUBLIC_DEMO VITE_SUPABASE_URL=https://abc.supabase.co VITE_SUPABASE_ANON_KEY=k sh $GATE "$T/empty"

echo
if [ "$fail" -ne 0 ]; then echo "bundle mode: FAILED — $fail of $((pass+fail))"; exit 1; fi
echo "bundle mode: all $pass checks passed"
