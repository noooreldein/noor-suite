#!/usr/bin/env bash
# Proves the licensed install for real: build the stack from provision.sh,
# activate it against a throwaway license service, restart it with its volumes
# kept, and check the copy is still licensed and still has its data.
#
#   bash tests/licensed-install/run.sh
#
# Needs Docker with the compose plugin, node and curl. Nothing leaves the
# machine: the keypair is generated here, the license service is a stub on the
# compose network, and the code exists only inside this run.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
export INSTALL_TEST_DIR="$ROOT/tests/licensed-install"
export TEST_CODE="${TEST_CODE:-MS-CI00-TEST-0001}"
export LICENSE_API="http://stub:9099"
export PROVISION_COMPOSE_EXTRA="$INSTALL_TEST_DIR/docker-compose.stub.yml"
BASE="${BASE_URL:-http://localhost:8080}"
COMPOSE=(docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.gate.yml -f "$PROVISION_COMPOSE_EXTRA")

say() { printf '\n=== %s\n' "$*"; }
fail() { printf '\nFAILED: %s\n' "$*" >&2; exit 1; }

# ---- 1. a keypair of our own, so the image trusts only this stub -----------
say "generating the test keypair"
mkdir -p "$INSTALL_TEST_DIR/keys"
node -e '
const fs = require("fs"), crypto = require("crypto");
const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
fs.writeFileSync(process.argv[1] + "/private.pem", privateKey.export({ type: "pkcs8", format: "pem" }));
fs.writeFileSync(process.argv[1] + "/public.pem", publicKey.export({ type: "spki", format: "pem" }));
' "$INSTALL_TEST_DIR/keys"
cp "$INSTALL_TEST_DIR/keys/public.pem" deploy/gate/public.pem

# ---- 2. the throwaway license service, up before the gate boots ------------
say "starting the stub license service"
"${COMPOSE[@]}" up -d stub
for i in $(seq 1 30); do
  if curl -fsS -o /dev/null http://localhost:9099/health; then break; fi
  [ "$i" = 30 ] && fail "the stub license service never answered"
  sleep 1
done

# ---- 3. the one command an operator runs -----------------------------------
say "provision.sh — build and start a licensed copy"
cd deploy
./provision.sh "$TEST_CODE"
cd "$ROOT"

say "waiting for the copy to answer"
for i in $(seq 1 60); do
  if curl -fsS -o /dev/null "$BASE/__madar/health"; then break; fi
  [ "$i" = 60 ] && fail "the copy never answered on $BASE"
  sleep 2
done

# ---- 4. it activated itself, and it is serving the app ---------------------
say "license state after boot"
state="$(curl -fsS "$BASE/__madar/state")"
echo "$state" | grep -q '"valid":true' || fail "the copy did not activate: $state"
# the gate stores and reports the code without separators
CODE_PLAIN="$(printf '%s' "$TEST_CODE" | tr -cd 'A-Z0-9')"
echo "$state" | grep -q "\"code\":\"$CODE_PLAIN\"" || fail "the stored license is not the code we provisioned: $state"

say "the app is served, not the activation screen"
html="$(curl -fsS "$BASE/")"
printf '%s' "$html" | grep -q 'id="root"' || fail "the gate did not serve the built app"
if printf '%s' "$html" | grep -q 'كود التفعيل'; then fail "the gate served the activation screen while licensed"; fi

say "the license is stored in the gate volume"
"${COMPOSE[@]}" exec -T gate sh -c 'cat /data/license.json' | grep -q '"payload"' || fail "no license.json in the gate data volume"

say "the stub saw exactly one activation"
acts="$(curl -fsS http://localhost:9099/__stats)"
echo "$acts" | grep -q '"activations":1' || fail "expected one activation, got: $acts"

# ---- 5. put something in the database --------------------------------------
say "writing a marker row into the database"
"${COMPOSE[@]}" exec -T db psql -U postgres -d noor -v ON_ERROR_STOP=1 -c \
  'create table if not exists ci_install_marker (id serial primary key, note text, at timestamptz default now());' \
  -c "insert into ci_install_marker (note) values ('survives a restart');"

# ---- 6. restart: containers replaced, volumes kept -------------------------
say "down and up again (volumes kept)"
"${COMPOSE[@]}" down --remove-orphans
"${COMPOSE[@]}" up -d

say "waiting for the copy after the restart"
for i in $(seq 1 60); do
  if curl -fsS -o /dev/null "$BASE/__madar/health"; then break; fi
  [ "$i" = 60 ] && fail "the copy never came back after the restart"
  sleep 2
done

# ---- 7. still licensed, still activated once, data still there -------------
say "license state after the restart"
state2="$(curl -fsS "$BASE/__madar/state")"
echo "$state2" | grep -q '"valid":true' || fail "the copy lost its license across the restart: $state2"
curl -fsS "$BASE/" | grep -q 'id="root"' || fail "the app was not served after the restart"

say "no second activation after the restart"
acts2="$(curl -fsS http://localhost:9099/__stats)"
echo "$acts2" | grep -q '"activations":1' || fail "the restart re-activated the copy: $acts2"

say "the marker row survived"
rows="$("${COMPOSE[@]}" exec -T db psql -U postgres -d noor -tAc 'select count(*) from ci_install_marker;')"
[ "$rows" = "1" ] || fail "expected 1 marker row after the restart, got $rows"

say "PASS — provisioned, activated, restarted, license and data survived"
