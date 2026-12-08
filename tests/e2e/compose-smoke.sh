#!/bin/sh
# Posts one real transaction through a running Noor Suite stack, then proves
# the database has it. Used by .github/workflows/compose.yml; also runnable by
# hand against any ./deploy/start.sh stack:
#
#   sh tests/e2e/compose-smoke.sh http://localhost:8080
#
# Needs curl, jq and docker (the database check runs psql inside the db
# container). Nothing here touches a secret except the public ANON_KEY.
set -eu

BASE=${BASE:-${1:-http://localhost:8080}}
COMPOSE_DIR=${COMPOSE_DIR:-deploy}
ENVF=${ENVF:-$COMPOSE_DIR/.env}
STAMP=$(date +%s)
EMAIL="smoke_${STAMP}@compose.test"
PASS="Compose${STAMP}!"
ORG="org_smoke_${STAMP}"
PRODUCT="prd_smoke_${STAMP}"
JOURNAL="jnl_smoke_${STAMP}"
NAME="CI Paracetamol ${STAMP}"

say() { printf 'smoke: %s\n' "$*"; }
die() { printf 'smoke: FAILED — %s\n' "$*" >&2; exit 1; }

ANON=$(sed -n 's/^ANON_KEY=//p' "$ENVF" | head -1)
PGDB=$(sed -n 's/^POSTGRES_DB=//p' "$ENVF" | head -1)
[ -n "$ANON" ] || die "no ANON_KEY in $ENVF"
[ -n "$PGDB" ] || PGDB=noor

# post <path> <json> [token]
post() {
  if [ -n "${3:-}" ]; then
    curl -sS -X POST "$BASE$1" -H "apikey: $ANON" -H "Authorization: Bearer $3" \
      -H 'Content-Type: application/json' -H 'Prefer: return=representation' -d "$2"
  else
    curl -sS -X POST "$BASE$1" -H "apikey: $ANON" -H 'Content-Type: application/json' -d "$2"
  fi
}

# ---- 1. the app itself is served by Caddy --------------------------------
say "app shell at $BASE"
curl -sS "$BASE/" | grep -q '<div id="root">' || die "the app shell is not being served at $BASE/"

# ---- 2. auth: create a real account --------------------------------------
say "signing up $EMAIL"
SIGNUP=$(post /auth/v1/signup "{\"email\":\"$EMAIL\",\"password\":\"$PASS\"}")
TOKEN=$(printf '%s' "$SIGNUP" | jq -r '.access_token // empty')
USER_ID=$(printf '%s' "$SIGNUP" | jq -r '.user.id // empty')
if [ -z "$TOKEN" ]; then
  say "no session on signup, signing in instead"
  SIGNIN=$(post "/auth/v1/token?grant_type=password" "{\"email\":\"$EMAIL\",\"password\":\"$PASS\"}")
  TOKEN=$(printf '%s' "$SIGNIN" | jq -r '.access_token // empty')
  USER_ID=$(printf '%s' "$SIGNIN" | jq -r '.user.id // empty')
fi
[ -n "$TOKEN" ] || die "auth returned no access token: $SIGNUP"
[ -n "$USER_ID" ] || die "auth returned no user id: $SIGNUP"

# ---- 3. a company, its membership, a product -----------------------------
say "creating company $ORG"
post /rest/v1/ns_orgs "{\"id\":\"$ORG\",\"name\":\"CI Clinic $STAMP\",\"owner_id\":\"$USER_ID\"}" "$TOKEN" >/dev/null
post /rest/v1/ns_members "{\"id\":\"mem_$STAMP\",\"org_id\":\"$ORG\",\"user_id\":\"$USER_ID\",\"role\":\"owner\"}" "$TOKEN" >/dev/null
say "posting product $PRODUCT"
post /rest/v1/ns_products "{\"id\":\"$PRODUCT\",\"user_id\":\"$USER_ID\",\"org_id\":\"$ORG\",\"data\":{\"id\":\"$PRODUCT\",\"name\":\"$NAME\",\"price\":25,\"cost\":10,\"stock\":7,\"branchStock\":{\"main\":7},\"minStock\":2}}" "$TOKEN" >/dev/null

# ---- 4. a balanced double-entry posting through the same API -------------
say "posting journal $JOURNAL (cash 100 / capital 100)"
post /rest/v1/ns_journals "{\"id\":\"$JOURNAL\",\"user_id\":\"$USER_ID\",\"org_id\":\"$ORG\",\"data\":{\"id\":\"$JOURNAL\",\"date\":\"2026-01-01\",\"note\":\"compose smoke\",\"source\":\"manual\",\"lines\":[{\"code\":\"1101\",\"debit\":100,\"credit\":0},{\"code\":\"3101\",\"debit\":0,\"credit\":100}]}}" "$TOKEN" >/dev/null

# ---- 5. read it back through the API -------------------------------------
GOT=$(curl -sS "$BASE/rest/v1/ns_products?id=eq.$PRODUCT&select=id,data" -H "apikey: $ANON" -H "Authorization: Bearer $TOKEN")
ROWS=$(printf '%s' "$GOT" | jq 'length')
[ "$ROWS" = "1" ] || die "the API read back $ROWS product rows, expected 1: $GOT"
[ "$(printf '%s' "$GOT" | jq -r '.[0].data.name')" = "$NAME" ] || die "the product came back with the wrong name: $GOT"
say "the API returns the product"

# ---- 6. and the database really has it -----------------------------------
sql() { docker compose -f "$COMPOSE_DIR/docker-compose.yml" exec -T db psql -U postgres -d "$PGDB" -tAc "$1" | tr -d '[:space:]'; }

PROD=$(sql "select count(*) from ns_products where id = '$PRODUCT' and org_id = '$ORG' and data->>'name' = '$NAME'")
[ "$PROD" = "1" ] || die "the database does not have the product row (count=$PROD)"
say "the database has the product"

BAL=$(sql "select coalesce(sum((l->>'debit')::numeric) - sum((l->>'credit')::numeric), 0) from ns_journals j, jsonb_array_elements(j.data->'lines') l where j.id = '$JOURNAL'")
[ "$BAL" = "0" ] || die "the journal does not balance in the database (debit-credit=$BAL)"
JN=$(sql "select count(*) from ns_journals where id = '$JOURNAL' and org_id = '$ORG'")
[ "$JN" = "1" ] || die "the database does not have the journal row (count=$JN)"
say "the database has the journal, and its two sides are equal"

printf 'smoke: PASSED — company %s, product %s, journal %s\n' "$ORG" "$PRODUCT" "$JOURNAL"
