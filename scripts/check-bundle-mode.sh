#!/bin/sh
# What is about to be published, and is it honest about it?
#
#   sh scripts/check-bundle-mode.sh dist
#
# A bundle reaches a link and stops being reviewable. This one did: Pages was serving a
# build with no VITE_SUPABASE_URL and no anon key, so the client fell back to
# http://localhost:54321 with the key "local-only" — a site that opens, shows a workspace,
# and cannot sign anyone in. The repository's answer is that the public build is a demo on
# purpose (VITE_PUBLIC_DEMO=1, and the workspace says «نسخة تجريبية — البيانات على جهازك»),
# which is a fine answer as long as it is the one that was built.
#
# So this refuses the middle state rather than refusing the demo. A build must declare one
# of two things, and the artifact must match what it declared:
#
#   demo    VITE_PUBLIC_DEMO=1: no backend at all, and the visitor is told so.
#   live    a configured backend: both variables set, and the host is in the bundle.
#
# Anything else fails, and the message says which variable to set or which mode to declare.
set -eu

DIST=${1:-dist}
fail() { echo "FAIL bundle: $1" >&2; exit 1; }

[ -d "$DIST" ] || fail "$DIST does not exist — nothing was built"
# The emptiness check below is what catches a missing build; the pipeline itself cannot, since
# `ls ... | head -1` reports head's status. Kept as a pipeline because it only lists, and the
# line after it is the guard that fails.
JS=$(ls "$DIST"/assets/main-*.js 2>/dev/null | head -1)
[ -n "$JS" ] || fail "$DIST has no assets/main-*.js — nothing was built"

DEMO=${VITE_PUBLIC_DEMO:-}
URL=${VITE_SUPABASE_URL:-}
KEY=${VITE_SUPABASE_ANON_KEY:-}

# The demo banner's own words, from the component that renders it.
BANNER='نسخة تجريبية'

if [ "$DEMO" = "1" ]; then
  if ! grep -qF "$BANNER" "$JS"; then
    fail "VITE_PUBLIC_DEMO=1 but the bundle does not carry the demo banner («$BANNER»), so a visitor is not told the data is local"
  fi
  if [ -n "$URL" ] || [ -n "$KEY" ]; then
    fail "VITE_PUBLIC_DEMO=1 with a backend configured — a demo that half-points at a server is the state nobody can reason about; unset VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY for a demo build"
  fi
  echo "ok    bundle: demo build, no backend, and the visitor is told"
  exit 0
fi

# Not a demo: it must be a working one.
[ -n "$URL" ] || fail "VITE_SUPABASE_URL is empty and VITE_PUBLIC_DEMO is not 1. A bundle without it points at http://localhost:54321 with the key \"local-only\": it opens, looks alive, and cannot sign anyone in. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (repository variables for the Pages build), or set VITE_PUBLIC_DEMO=1 if this deploy is meant to be the demo."
[ -n "$KEY" ] || fail "VITE_SUPABASE_ANON_KEY is empty. Set it beside VITE_SUPABASE_URL, or set VITE_PUBLIC_DEMO=1 if this deploy is meant to be the demo."
HOST=$(printf '%s' "$URL" | sed -E 's#^https?://##; s#/.*$##')
[ -n "$HOST" ] || fail "VITE_SUPABASE_URL has no host: $URL"
grep -qF "$HOST" "$JS" || fail "the bundle does not contain $HOST, so the build did not pick up VITE_SUPABASE_URL"
echo "ok    bundle: live build against $HOST"
