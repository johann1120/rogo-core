#!/usr/bin/env bash
# Public-origin smoke for a deployed box (production-deploy.md Phase 3).
#
# Exists because `scripts/deploy.sh` verifies from INSIDE the box — it curls
# 127.0.0.1:8080, which proves the containers serve but proves nothing about
# the path a person actually takes: TLS, the Tailscale `serve` mapping, the
# port, and above all the Auth0 round trip, whose redirect_uri and audience
# are derived from PUBLIC_URL and are wrong in exactly the ways a box-local
# check cannot see (the opaque-access-token bug, dc3879c, was one of these).
#
# Runs from the laptop, unauthenticated. It ends where a login begins; the
# logged-in half of the journey is the browser step in the deploy skill.
#
#   PUBLIC_URL=https://host:port scripts/prod-smoke.sh
#   pnpm prod:smoke -- --target mac02
set -euo pipefail

PUBLIC_URL="${PUBLIC_URL:-}"
[ -n "$PUBLIC_URL" ] || { echo "prod-smoke: PUBLIC_URL is not set" >&2; exit 2; }
PUBLIC_URL="${PUBLIC_URL%/}"

fails=0
pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1" >&2; fails=$((fails + 1)); }

# curl once, keep both the status and the headers/body the assertions read.
# --max-time so an unreachable tailnet fails in seconds rather than hanging.
CURL=(curl -sS --max-time 20)

echo "prod-smoke: $PUBLIC_URL"

# 1. The origin answers at all, over the real TLS the operator's browser uses.
#    /livez touches no dependency — it fails exactly when the module graph or
#    the serve mapping is broken, not when Postgres is slow.
status="$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$PUBLIC_URL/livez" || echo 000)"
if [ "$status" = "200" ]; then pass "GET /livez → 200"
else fail "GET /livez → $status (expected 200) — TLS, Tailscale serve, or the api is down"; fi

# 2. Auth is enforced on the PUBLIC origin, not just on 127.0.0.1:8080. A
#    proxy that forwards a stale header or a bypass build shows up here.
status="$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$PUBLIC_URL/api/change-requests" || echo 000)"
if [ "$status" = "401" ]; then pass "GET /api/change-requests (no token) → 401"
else fail "GET /api/change-requests (no token) → $status (expected 401) — auth is not enforced"; fi

# 3. The web app server-renders. A Next build that boots but throws on render
#    still answers /livez (that is the api) — this is the check for the web.
body="$("${CURL[@]}" "$PUBLIC_URL/" || true)"
if printf '%s' "$body" | grep -q '/auth/login'; then pass "GET / → signed-out page with a sign-in link"
else fail "GET / did not render the signed-out page (no /auth/login link in the HTML)"; fi

# 4. An authed route redirects rather than rendering. Proves the (authed)
#    layout's session guard is live on this build.
loc="$("${CURL[@]}" -o /dev/null -w '%{redirect_url}' "$PUBLIC_URL/change-requests" || true)"
case "$loc" in
  */auth/login*) pass "GET /change-requests → redirect to /auth/login" ;;
  "") fail "GET /change-requests did not redirect — the authed guard is not running" ;;
  *) fail "GET /change-requests redirected to $loc (expected /auth/login)" ;;
esac

# 5. The Auth0 hand-off is correctly parameterised. THE check this script
#    exists for: redirect_uri is built from PUBLIC_URL, so a wrong port or
#    scheme in the target file surfaces here and nowhere else; and `audience`
#    must be present or every access token comes back opaque and the API
#    rejects it (dc3879c) — a failure no page load reveals until you sign in.
authorize="$("${CURL[@]}" -o /dev/null -w '%{redirect_url}' "$PUBLIC_URL/auth/login" || true)"
if [ -z "$authorize" ]; then
  fail "GET /auth/login did not redirect to Auth0"
else
  case "$authorize" in
    https://*/authorize\?*) pass "GET /auth/login → Auth0 /authorize" ;;
    *) fail "GET /auth/login redirected to $authorize (expected an Auth0 /authorize URL)" ;;
  esac
  case "$authorize" in
    *audience=*) pass "authorize URL carries audience (tokens will be JWTs)" ;;
    *) fail "authorize URL has NO audience — access tokens will be opaque and the API will reject them" ;;
  esac
  # The redirect_uri is URL-encoded in the query; compare against the encoded
  # PUBLIC_URL rather than decoding, so this stays POSIX-simple.
  encoded="$(printf '%s' "$PUBLIC_URL/auth/callback" | sed 's|:|%3A|g; s|/|%2F|g')"
  case "$authorize" in
    *"$encoded"*) pass "authorize redirect_uri matches PUBLIC_URL" ;;
    *) fail "authorize redirect_uri does not match $PUBLIC_URL/auth/callback — APP_BASE_URL on the box disagrees with the target file" ;;
  esac

  # 6. Auth0 ACCEPTS that request. Everything above proves the app BUILDS a
  #    correct authorize URL; none of it can see Auth0 refusing it, because
  #    that is a tenant setting rather than anything the deploy ships. One more
  #    hop separates the two: a healthy tenant sends the browser on to the
  #    login page, a misconfigured one bounces straight back to
  #    /auth/callback?error=... and nobody can sign in.
  #
  #    This is the check that catches a missing client grant for the audience —
  #    an outage where /livez, /, the 401 and the authorize URL itself all stay
  #    green and the app is completely unusable.
  next_hop="$("${CURL[@]}" -o /dev/null -w '%{redirect_url}' "$authorize" || true)"
  case "$next_hop" in
    *error=*)
      reason="$(printf '%s' "$next_hop" | sed 's/.*error_description=//; s/&.*//' \
                | sed 's/%20/ /g; s/%22/"/g; s/%3A/:/g; s/%2F/\//g; s/+/ /g')"
      fail "Auth0 REJECTED the authorize request — $reason"
      ;;
    "")
      fail "the Auth0 authorize URL did not redirect — cannot tell whether sign-in works"
      ;;
    *)
      pass "Auth0 accepted the authorize request (sign-in reaches the login page)"
      ;;
  esac
fi

if [ "$fails" -ne 0 ]; then
  echo "prod-smoke: FAIL ($fails)" >&2
  exit 1
fi
echo "prod-smoke: PASS"
