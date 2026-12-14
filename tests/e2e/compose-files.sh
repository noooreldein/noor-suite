#!/bin/sh
# Exercises the file door on a running stack: upload, read back, another
# company refused, no session refused, and the size cap enforced by the server.
#   sh tests/e2e/compose-files.sh http://localhost:8080
set -eu

BASE=${BASE:-${1:-http://localhost:8080}}
COMPOSE_DIR=${COMPOSE_DIR:-deploy}
ENVF=${ENVF:-$COMPOSE_DIR/.env}
STAMP=$(date +%s)
PASS="Compose${STAMP}!"
ANON=$(sed -n 's/^ANON_KEY=//p' "$ENVF" | head -1)
[ -n "$ANON" ] || { echo "files: no ANON_KEY in $ENVF" >&2; exit 1; }

say() { printf 'files: %s\n' "$*"; }
wait_for_door() {
  i=0
  while [ "$i" -lt 90 ]; do
    body=$(curl -s "$BASE/files/nothing" 2>/dev/null || true)
    case "$body" in
      *unauthorized*) return 0 ;;
    esac
    i=$((i + 1)); sleep 2
  done
  printf 'files: the door never answered as itself (last body: %s)\n' "$body" >&2
  return 1
}
die() { printf 'files: FAILED — %s\n' "$*" >&2; exit 1; }
post() { curl -sS -X POST "$BASE$1" -H "apikey: $ANON" -H 'Content-Type: application/json' ${3:+-H "Authorization: Bearer $3"} -d "$2"; }

make_company() { # make_company <tag> → prints "token org uid"
  tag=$1
  email="files_${STAMP}_${tag}@compose.test"
  s=$(post /auth/v1/signup "{\"email\":\"$email\",\"password\":\"$PASS\"}")
  t=$(printf '%s' "$s" | jq -r '.access_token // empty')
  u=$(printf '%s' "$s" | jq -r '.user.id // empty')
  [ -n "$t" ] || die "no token for $email: $s"
  o="org_files_${STAMP}_${tag}"
  post /rest/v1/ns_orgs "{\"id\":\"$o\",\"name\":\"Files $tag\",\"owner_id\":\"$u\"}" "$t" >/dev/null
  post /rest/v1/ns_members "{\"id\":\"mem_$o\",\"org_id\":\"$o\",\"user_id\":\"$u\",\"role\":\"owner\"}" "$t" >/dev/null
  printf '%s %s %s' "$t" "$o" "$u"
}

set -- $(make_company a); TA=$1; OA=$2
set -- $(make_company b); TB=$1; OB=$2

say "waiting for the file door"
wait_for_door || exit 1

head -c 4096 /dev/urandom > /tmp/files-small.bin
before=$(sha256sum /tmp/files-small.bin | cut -d' ' -f1)

say "uploading as company A"
# the service can accept the port a moment before it is ready to serve; retry
ID=""
i=0
while [ "$i" -lt 90 ]; do
  UP=$(curl -sS -w '\nstatus=%{http_code}' -X POST "$BASE/files?org=$OA&name=contract.pdf" -H "Authorization: Bearer $TA" -H 'Content-Type: application/pdf' --data-binary @/tmp/files-small.bin 2>&1 || true)
  ID=$(printf '%s' "$UP" | sed '/^status=/d' | jq -r '.id // empty' 2>/dev/null || true)
  [ -n "$ID" ] && break
  i=$((i + 1)); sleep 2
done
[ -n "$ID" ] || die "upload refused after $i tries: $UP"
say "stored as $ID"

curl -sS -o /tmp/files-back.bin -w '%{http_code}' "$BASE/files/$ID" -H "Authorization: Bearer $TA" > /tmp/files-code.txt
[ "$(cat /tmp/files-code.txt)" = "200" ] || die "owner could not read the file back ($(cat /tmp/files-code.txt))"
after=$(sha256sum /tmp/files-back.bin | cut -d' ' -f1)
[ "$before" = "$after" ] || die "the bytes changed: $before -> $after"
say "owner reads it back byte for byte"

code=$(curl -sS -o /dev/null -w '%{http_code}' "$BASE/files/$ID" -H "Authorization: Bearer $TB")
[ "$code" = "404" ] || die "another company got $code instead of 404"
say "another company with the real id gets 404"

code=$(curl -sS -o /dev/null -w '%{http_code}' "$BASE/files/$ID")
[ "$code" = "401" ] || die "no session got $code instead of 401"
say "no session gets 401"

head -c $((10 * 1024 * 1024 + 102400)) /dev/zero > /tmp/files-big.bin
code=$(curl -sS -o /tmp/files-big.json -w '%{http_code}' -X POST "$BASE/files?org=$OA&name=big.pdf" -H "Authorization: Bearer $TA" --data-binary @/tmp/files-big.bin)
[ "$code" = "413" ] || die "10.1 MB got $code instead of 413: $(cat /tmp/files-big.json)"
say "10.1 MB is refused with 413"

echo "FILES PROOF OK: $ID, $before"
printf '%s %s %s\n' "$ID" "$TA" "$OA" > /tmp/files-ctx.txt
