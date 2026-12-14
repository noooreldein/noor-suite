#!/bin/sh
# Publish the Suite to the public demo at demo.madartech.cc.
#
#   CLOUDFLARE_API_TOKEN=... sh scripts/publish-demo.sh
#
# demo.madartech.cc is not GitHub Pages and it is not a git-connected Pages
# project. It is the Cloudflare Worker `madar-suite-host`, which for that one
# host fetches the Pages project `madar-demo` and returns it unchanged (the
# `x-madar-passthrough` header on every response is that). So a publish is one
# Pages deploy and nothing else: no DNS, no Worker edit, no project setting.
#
# Two things this does that a bare `wrangler pages deploy` does not:
#
# 1. It stamps the build. The artifact carries the commit it was built from, so
#    "what is on the domain" is answerable with one curl instead of an argument.
#    The previous publishes were stamped by hand and the repo had no script for
#    it, which is why the domain sat 185 commits behind until someone noticed.
#
# 2. It reads the domain back after deploying and fails if the served build is
#    not the build it just deployed. A deploy that is not read back is a deploy
#    you are trusting rather than one you have checked — and this domain has a
#    Worker and an edge cache in front of the origin, so the read-back is the
#    only thing that proves the visitor gets the new build.
set -eu

PROJECT=madar-demo
BRANCH=main
DOMAIN=demo.madartech.cc
ORIGIN=https://madar-demo-btj.pages.dev

die() { echo "FAIL publish: $1" >&2; exit 1; }

# --- the credential, checked before anything is built ------------------------
# A missing token used to mean a half-run: build, stamp, then fail at the last
# step and leave the working tree looking published. It fails here instead.
[ -n "${CLOUDFLARE_API_TOKEN:-}" ] || die "CLOUDFLARE_API_TOKEN is not set. Create a token with Zone → Pages → Edit (Cloudflare dashboard → My Profile → API Tokens), export it, and run again. Nothing was built and nothing was published."
ACCOUNT=${CLOUDFLARE_ACCOUNT_ID:-4e591f0e2ee7333816fb7ad55a526de7}
export CLOUDFLARE_API_TOKEN ACCOUNT

[ -d .git ] || die "run this from the repository root"
[ -f scripts/check-bundle-mode.sh ] || die "scripts/check-bundle-mode.sh is missing — wrong directory?"

# --- the build --------------------------------------------------------------
# The public build is a demo on purpose: no backend, and the workspace says so
# in its own words. The two backend variables are cleared rather than assumed
# unset, so a shell that has a live backend configured cannot leak it into a
# build that is about to be handed to strangers.
SHA=$(git rev-parse --short HEAD)
DIRTY=$(git status --porcelain | head -1)
[ -z "$DIRTY" ] || SHA="$SHA-dirty"
echo "publishing $SHA from $(pwd)"

rm -rf dist
env -u VITE_SUPABASE_URL -u VITE_SUPABASE_ANON_KEY VITE_PUBLIC_DEMO=1 npm run build >/tmp/publish-demo-build.log 2>&1 \
  || { tail -20 /tmp/publish-demo-build.log >&2; die "the build failed (log: /tmp/publish-demo-build.log)"; }

# --- the stamp --------------------------------------------------------------
node - "$SHA" <<'NODE'
const fs = require('node:fs');
const sha = process.argv[2];
const p = 'dist/index.html';
let s = fs.readFileSync(p, 'utf8');
s = s.replace(/\s*<meta name="madar-build"[^>]*>/g, '').replace(/\s*<meta name="madar-demo"[^>]*>/g, '');
const stamp = `<meta name="madar-build" content="${sha}" />\n  <meta name="madar-demo" content="guest-only" />`;
if (!s.includes('</title>')) { console.error('no </title> in dist/index.html'); process.exit(1); }
s = s.replace('</title>', `</title>\n  ${stamp}`);
fs.writeFileSync(p, s);
NODE
grep -q "name=\"madar-build\" content=\"$SHA\"" dist/index.html || die "the stamp did not land in dist/index.html"

# --- the artifact is what it says it is -------------------------------------
VITE_PUBLIC_DEMO=1 sh scripts/check-bundle-mode.sh dist || die "the bundle gate refused this artifact; nothing was published"

# --- deploy -----------------------------------------------------------------
OUT=/tmp/publish-demo-deploy.log
npx --yes wrangler@4 pages deploy dist --project-name "$PROJECT" --branch "$BRANCH" --commit-dirty=true >"$OUT" 2>&1 \
  || { tail -20 "$OUT" >&2; die "the deploy failed (log: $OUT)"; }
URL=$(grep -oE 'https://[a-z0-9]+\.'$PROJECT'\.pages\.dev' "$OUT" | tail -1)
[ -n "$URL" ] || { cat "$OUT" >&2; die "the deploy printed no deployment URL"; }
DEPLOY=$(echo "$URL" | sed -E 's#https://([a-z0-9]+)\..*#\1#')

# --- read the domain back ---------------------------------------------------
# The edge can serve the previous deployment for a few seconds after an upload
# (seen: about 30), so this retries rather than failing on the first miss. What
# it never does is accept a different sha: a build that did not arrive is not a
# publish, however green the deploy log was.
SERVED=
i=0
while [ $i -lt 12 ]; do
  BODY=$(curl -fsS --max-time 20 -H 'cache-control: no-cache' "https://$DOMAIN/?cb=$(date +%s)-$i" 2>/dev/null || true)
  SERVED=$(printf '%s' "$BODY" | grep -oE '<meta name="madar-build" content="[^"]+"' | head -1 | sed -E 's/.*content="([^"]+)".*/\1/')
  [ "$SERVED" = "$SHA" ] && break
  i=$((i + 1))
  sleep 5
done
[ "$SERVED" = "$SHA" ] || die "$DOMAIN is serving '${SERVED:-nothing}' after 60s, not $SHA. The deploy exists ($DEPLOY) but visitors are not getting it."

echo
echo "published and verified"
echo "  domain     https://$DOMAIN"
echo "  build      $SHA"
echo "  deploy     $DEPLOY  ($URL)"
echo "  origin     $ORIGIN"
