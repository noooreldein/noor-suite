#!/bin/sh
# Does the dash gate catch the shape it exists for, and only that shape?
#
#   sh tests/dash-after-number-selftest.sh
#
# Three lines are written into one temporary file: a digit, a plain hyphen and Arabic (the shape
# that reads as a minus), a date range (must not be flagged), and a middot separator (the fix,
# must not be flagged). The real gate runs over the tree with that file in it. Both directions
# matter: a gate that flags dates teaches everyone to ignore it.
set -eu
cd "$(dirname "$0")/.."
FIX=src/__dash_selftest.tsx
cleanup() { rm -f "$FIX"; }
trap cleanup EXIT

cat > "$FIX" <<'TSX'
export const a = <span>باقي 6 - أعد الطلب</span>;
export const b = <span>من 2026-12-14 إلى اليوم</span>;
export const c = <span>باقي 6 · أعد الطلب</span>;
TSX

OUT=$(node scripts/dash-after-number.mjs 2>&1 || true)
fails=0
check() { if printf '%s' "$OUT" | grep -qF "$1"; then echo "PASS  $2"; else echo "FAIL  $2"; fails=$((fails+1)); fi; }
nocheck() { if printf '%s' "$OUT" | grep -qF "$1"; then echo "FAIL  $2"; fails=$((fails+1)); else echo "PASS  $2"; fi; }

check "__dash_selftest.tsx:1" "a hyphen between a numeral and Arabic is caught"
nocheck "__dash_selftest.tsx:2" "a date range is not flagged"
nocheck "__dash_selftest.tsx:3" "a middot separator is not flagged"

if [ "$fails" -ne 0 ]; then echo; echo "$fails check(s) failed"; exit 1; fi
echo; echo "dash-after-number-selftest: all checks passed"
