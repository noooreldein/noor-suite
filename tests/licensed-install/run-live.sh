#!/usr/bin/env bash
# Proves provision.sh against the LIVE Madar license service, with a real code.
#
# The stub run (run.sh) proves the plumbing with a throwaway keypair. This one
# proves the line that decides whether a customer's install actually registers:
# the gate talks to https://madar-license.madar-tech.workers.dev, sends the code
# an operator would send, verifies the signature with the real public key, and
# keeps the license across a restart.
#
#   LICENSE_CODE=MS-XXXX-XXXX-XXXX bash tests/licensed-install/run-live.sh
#
# Nothing is published. The copy runs on plain HTTP on the runner; no domain is
# involved. The code must exist on the live service and must have a free
# activation slot.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
export LICENSE_API="${LICENSE_API:-https://madar-license.madar-tech.workers.dev}"
export TEST_CODE="${LICENSE_CODE:?set LICENSE_CODE to a real code from the live service}"
BASE="${BASE_URL:-http://localhost:8080}"
COMPOSE=(docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.gate.yml)

say() { printf '\n=== %s\n' "$*"; }
fail() { printf '\nFAILED: %s\n' "$*" >&2; exit 1; }

say "the gate trusts the live public key"
# run.sh replaces this with a throwaway key; the live run must use the real one
git diff --quiet -- deploy/gate/public.pem || fail "deploy/gate/public.pem was modified — the live run needs the real key"

say "the live license service answers"
curl -fsS -o /dev/null "$LICENSE_API/" || fail "cannot reach $LICENSE_API"

say "provision.sh — build and start a licensed copy against the live service"
cd deploy
./provision.sh "$TEST_CODE"
cd "$ROOT"

say "waiting for the copy to answer"
for i in $(seq 1 60); do
  if curl -fsS -o /dev/null "$BASE/__madar/health"; then break; fi
  [ "$i" = 60 ] && fail "the copy never answered on $BASE"
  sleep 2
done

say "license state after boot"
state="$(curl -fsS "$BASE/__madar/state")"
echo "$state" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps({k:d.get(k) for k in ("valid","activated","reason","offline","offline_days")}, ensure_ascii=False))'
echo "$state" | grep -q '"valid":true' || fail "the copy did not activate against the live service: $state"
say "what the live service signed"
python3 - "$state" "$TEST_CODE" <<'PY'
import base64, json, sys
st = json.loads(sys.argv[1])
payload = base64.urlsafe_b64decode(st["saved"]["payload"] + "=" * (-len(st["saved"]["payload"]) % 4))
lic = json.loads(payload)
print(json.dumps({
    "license_id": lic.get("license_id"),
    "code": lic.get("code"),
    "product": lic.get("product"),
    "plan": lic.get("plan", {}).get("id"),
    "limits": lic.get("plan", {}).get("limits"),
    "starts_on": lic.get("starts_on"),
    "expires_on": lic.get("expires_on"),
    "days_remaining": lic.get("days_remaining"),
    "install_id": lic.get("install_id"),
}, ensure_ascii=False, indent=1))
open("/tmp/live-license.json", "w").write(json.dumps(lic))
# the state endpoint redacts the code, so the code is checked in the signed payload
want = "".join(ch for ch in sys.argv[2] if ch.isalnum())
got = "".join(ch for ch in str(lic.get("code") or "") if ch.isalnum())
if want and got != want:
    raise SystemExit("the stored license is not the code we provisioned")
print("code in the signed payload matches the code provisioned")
PY

say "the app is served, not the activation screen"
html="$(curl -fsS "$BASE/")"
printf '%s' "$html" | grep -q 'id="root"' || fail "the gate did not serve the built app"
if printf '%s' "$html" | grep -q 'كود التفعيل'; then fail "the gate served the activation screen while licensed"; fi

say "the license is stored in the gate volume"
"${COMPOSE[@]}" exec -T gate sh -c 'cat /data/license.json' | grep -q '"payload"' || fail "no license.json in the gate data volume"

say "writing a marker row into the database"
"${COMPOSE[@]}" exec -T db psql -U postgres -d noor -v ON_ERROR_STOP=1 -c \
  'create table if not exists ci_install_marker (id serial primary key, note text, at timestamptz default now());' \
  -c "insert into ci_install_marker (note) values ('survives a restart');"

say "down and up again (volumes kept)"
"${COMPOSE[@]}" down --remove-orphans
"${COMPOSE[@]}" up -d

say "waiting for the copy after the restart"
for i in $(seq 1 60); do
  if curl -fsS -o /dev/null "$BASE/__madar/health"; then break; fi
  [ "$i" = 60 ] && fail "the copy never came back after the restart"
  sleep 2
done

say "still licensed after the restart, still the same install"
state2="$(curl -fsS "$BASE/__madar/state")"
echo "$state2" | grep -q '"valid":true' || fail "the copy lost its license across the restart: $state2"
curl -fsS "$BASE/" | grep -q 'id="root"' || fail "the app was not served after the restart"

say "the marker row survived"
rows="$("${COMPOSE[@]}" exec -T db psql -U postgres -d noor -tAc 'select count(*) from ci_install_marker;')"
[ "$rows" = "1" ] || fail "expected 1 marker row after the restart, got $rows"

say "install id, for checking the activation count on the live service"
python3 - <<'PY'
import json
lic = json.load(open("/tmp/live-license.json"))
print("license_id=" + str(lic.get("license_id")))
print("install_id=" + str(lic.get("install_id")))
PY

say "PASS — provisioned, activated against the live service, restarted, license and data survived"
