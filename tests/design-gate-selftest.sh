#!/bin/sh
# Does the design gate still catch what it was written to catch?
#
#   sh tests/design-gate-selftest.sh
#
# A gate that has never failed is a gate nobody has proved. This writes one temporary file
# holding the three shapes the gate exists for — a named colour, a hex outside the token block,
# and a mask gradient with a real colour beside it on the same line — runs the real gate, and
# requires the first two and the third to be reported while the mask's own alpha value is not.
# Then it removes the file, so the tree is left as it was found.
set -eu
cd "$(dirname "$0")/.."
FIX=src/styles/__gate_selftest.css
cleanup() { rm -f "$FIX"; }
trap cleanup EXIT

cat > "$FIX" <<'CSS'
.selftest-named { color: green; }
.selftest-hex { background: #0d5a6b; }
.selftest-mask { -webkit-mask-image: linear-gradient(to left, #000 92%, transparent); color: red; }
/* a comment is not a paint: the ink here is #111827, and that is prose, not a colour slot */
.selftest-after-comment { color: var(--ink); }
CSS

OUT=$(node scripts/design-gate.mjs 2>&1 || true)
fails=0
check() { # $1 = must appear, $2 = label
  if printf '%s' "$OUT" | grep -qF "$1"; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails+1)); fi
}
check "color: green" "a named colour is caught"
check "#0d5a6b" "a hex outside the token block is caught"
check "color: red" "a real colour beside a mask gradient on the same line is caught"
if printf '%s' "$OUT" | grep -q "#111827"; then
  echo "FAIL  a hex inside a comment is not reported"
  fails=$((fails+1))
else
  echo "PASS  a hex inside a comment is not reported"
fi
if printf '%s' "$OUT" | grep -q "__gate_selftest.css:3.*#000"; then
  echo "FAIL  the mask's own alpha value is not reported"
  fails=$((fails+1))
else
  echo "PASS  the mask's own alpha value is not reported"
fi

if [ "$fails" -ne 0 ]; then echo; echo "$fails check(s) failed"; exit 1; fi
echo; echo "design-gate-selftest: all checks passed"
