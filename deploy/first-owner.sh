#!/bin/sh
# Create the first owner of a fresh install, once.
#
#   ADMIN_EMAIL=owner@clinic.example ADMIN_PASSWORD_FILE=/root/owner.pw sh deploy/first-owner.sh
#
# Sign-up is closed by default, so a fresh install has no way in until this runs. It is
# deliberately a script and not an endpoint: it needs the service key, it refuses to run when
# any user already exists, and it proves the account works by signing in through the same
# public endpoint the app uses rather than by trusting that the insert succeeded.
set -eu

: "${API_URL:=http://localhost:8088}"
: "${ADMIN_EMAIL:?set ADMIN_EMAIL to the owner's address}"
: "${ADMIN_PASSWORD_FILE:?set ADMIN_PASSWORD_FILE to a file holding the password — never on the command line}"
: "${SERVICE_KEY_FILE:=/run/secrets/service_role_key}"

say() { printf '%s\n' "$*" >&2; }
die() { say "first-owner: $*"; exit 1; }

[ -r "$ADMIN_PASSWORD_FILE" ] || die "cannot read $ADMIN_PASSWORD_FILE"
[ -r "$SERVICE_KEY_FILE" ] || die "cannot read the service key at $SERVICE_KEY_FILE (set SERVICE_KEY_FILE)"
PASSWORD=$(cat "$ADMIN_PASSWORD_FILE")
SERVICE_KEY=$(cat "$SERVICE_KEY_FILE")
[ "${#PASSWORD}" -ge 12 ] || die "the password is shorter than 12 characters"

command -v curl >/dev/null 2>&1 || die "curl is not installed"

# Refuse to run twice: a second owner is a decision for the people already inside, not for an
# install script.
#
# This guard used to read the list through a pipeline that ended in `wc -c`, so its exit status
# was wc's, never curl's. A stack that answered 502 therefore looked exactly like an install
# with no users, and the script went on to create one. It failed closed only by accident, when
# the create call hit the same 502. The list is read into a variable first: if the admin API
# cannot be read, this refuses rather than assuming the install is empty.
USERS=$(curl -fsS "$API_URL/auth/v1/admin/users?per_page=1" -H "apikey: $SERVICE_KEY" \
        -H "Authorization: Bearer $SERVICE_KEY") \
  || die "could not read the user list from $API_URL — refusing to guess whether this install is empty"
printf '%s' "$USERS" | grep -q '"users"' \
  || die "the admin API answered without a user list — refusing to guess whether this install is empty"
COUNT=$(printf '%s' "$USERS" | sed -n 's/.*"users"[[:space:]]*:[[:space:]]*\[\(.*\)\].*/\1/p' | wc -c)
if [ "$COUNT" -gt 1 ]; then
  die "this install already has users — sign up is closed on purpose; invite the next person from the app"
fi

say "creating $ADMIN_EMAIL"
curl -fsS -X POST "$API_URL/auth/v1/admin/users" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$PASSWORD\",\"email_confirm\":true}" >/dev/null \
  || die "the admin API refused to create the user"

# Prove it by signing in the way the app does, not by trusting the create call.
TOKEN=$(curl -fsS -X POST "$API_URL/auth/v1/token?grant_type=password" \
  -H "apikey: $SERVICE_KEY" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$PASSWORD\"}" \
  | sed -n 's/.*"access_token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
[ -n "$TOKEN" ] || die "the user was created but signing in did not return a token — check GOTRUE_MAILER_AUTOCONFIRM"

say "ok: $ADMIN_EMAIL can sign in. Open the app and create the company."
