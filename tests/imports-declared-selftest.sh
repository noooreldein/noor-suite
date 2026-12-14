#!/bin/sh
# Both directions, over a tree small enough to read: the gate must pass a script that imports
# only a declared package and builtins, must fail an undeclared one and name it, and must fail a
# declared package that is not installed. A gate that has never failed is a gate nobody has proved.
set -u
DIR=$(dirname "$0")
cd "$DIR/.." || exit 1
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/scripts" "$TMP/node_modules/declared-pkg"
cat > "$TMP/package.json" <<'JSON'
{ "name": "probe", "dependencies": { "declared-pkg": "1.0.0" } }
JSON
cat > "$TMP/scripts/good.mjs" <<'JS'
import fs from 'node:fs';
import x from 'declared-pkg';
import './local.mjs';
export default [fs, x];
JS
if ! out=$(node scripts/imports-declared.mjs --root "$TMP" 2>&1); then
  echo "FAIL: rejected a script importing only a declared package, builtins and a relative path: $out"
  exit 1
fi
cat > "$TMP/scripts/bad.mjs" <<'JS'
import y from 'undeclared-pkg';
export default y;
JS
if out=$(node scripts/imports-declared.mjs --root "$TMP" 2>&1); then
  echo "FAIL: passed a script importing an undeclared package"
  exit 1
fi
case "$out" in
  *undeclared-pkg*) ;;
  *) echo "FAIL: failed without naming the package: $out"; exit 1 ;;
esac
rm "$TMP/scripts/bad.mjs"
rm -rf "$TMP/node_modules/declared-pkg"
if out=$(node scripts/imports-declared.mjs --root "$TMP" 2>&1); then
  echo "FAIL: passed a declared package that is not installed"
  exit 1
fi
echo "imports-declared-selftest: declared passes, undeclared fails and is named, declared-but-missing fails"
