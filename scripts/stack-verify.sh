#!/usr/bin/env bash
# Verifies the RUNNING dev stack matches this working tree.
#
# Exists because every host-side check validates artifacts nobody ships:
# typecheck reads the host's build output, tests use Vite's resolver, and
# neither can see what a container actually loaded. This asks the containers.
set -euo pipefail

API_URL="${API_URL:-http://localhost:19301}"
WEB_URL="${WEB_URL:-http://localhost:19300}"
# The three services' names in THIS project. `api`/`worker`/`web` everywhere
# except the develop environment, whose services are `api-develop` etc.
# because it shares the dev project's network and compose publishes every
# service name as a DNS alias there (docker-compose.develop.yml). The deploy
# recipe sets these per environment; a bare run in the clone keeps the defaults.
API_SERVICE="${API_SERVICE:-api}"
WORKER_SERVICE="${WORKER_SERVICE:-worker}"
WEB_SERVICE="${WEB_SERVICE:-web}"
# Ask compose which container is THIS project's api rather than assuming
# `rogo-api-1`. A box can run more than one Rogo project at once — mac02 hosts
# the prod stack (`rogo`) and the operator's local stack (`rogo-local`) side by
# side, and `pnpm e2e:smoke` / `pnpm check:all` add the e2e stack `rogo-core-e2e-1` —
# so a hardcoded name silently verifies the working tree against SOMEONE ELSE'S
# container and reports export drift that does not exist. Falls back to the old
# default only if compose cannot answer.
# Drain every row before returning the first match: early awk exit can give
# compose SIGPIPE under pipefail and abort a healthy stack's verification.
API_CONTAINER="${API_CONTAINER:-$(docker compose ps --format '{{.Service}} {{.Name}}' 2>/dev/null \
  | awk -v s="$API_SERVICE" '$1==s && !found {name=$2; found=1} END {if (found) print name}')}"
API_CONTAINER="${API_CONTAINER:-rogo-api-1}"
fail() { echo "FAIL: $*" >&2; exit 1; }

# 1. Containers are healthy — not merely "Up". `tsx watch` keeps a dead
#    process alive after a module error, so "Up" proves nothing.
for svc in "$API_SERVICE" "$WORKER_SERVICE" "$WEB_SERVICE"; do
  state=$(docker compose ps --format '{{.Service}} {{.State}} {{.Health}}' 2>/dev/null \
          | awk -v s="$svc" '$1==s {print $2" "$3}')
  [ -n "$state" ] || fail "$svc is not running"
  case "$state" in
    *unhealthy*|*starting*) fail "$svc is $state" ;;
  esac
done

# 2. The app actually serves. A liveness route that touches no dependency —
#    this fails exactly when the module graph did not load.
#    NEVER probe /health or /api/system-status here (system-processing-status
#    Phase 6): a first bring-up is `down` by design — nothing is assigned yet —
#    and a verify that fails on it rolls the deploy back, taking away the very
#    pages the operator fixes it from. Verify proves the stack RUNS; the system
#    status says whether it can do work, and that is corrected afterwards.
curl -fsS "$API_URL/livez" >/dev/null || fail "api not serving $API_URL/livez"
# The worker publishes no host port; ask it from inside. /livez answers only
# while its Temporal worker is RUNNING — the api answering proves nothing
# about the pipeline moving.
docker compose exec -T -u node "$WORKER_SERVICE" node -e "fetch('http://127.0.0.1:4501/livez').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
  || fail "$WORKER_SERVICE not serving /livez"
curl -fsS -o /dev/null "$WEB_URL/" || fail "web not serving $WEB_URL/"

# 3. Export parity: does the container's @rogo/api-schemas expose the same
#    symbols as this working tree? This is the check that would have caught
#    "does not provide an export named 'assessmentSeedSchema'" in seconds.
#    Only meaningful where a host-side comparison exists at all: dev
#    bind-mounts packages/api-schemas/dist, which can go stale relative to a
#    rebuilt host copy — the class of bug this catches. A prod box has no
#    host-level `pnpm install` and no bind mounts of built artifacts (the
#    image is self-contained, built fresh from the exact deployed SHA), so
#    there is nothing to drift against and the comparison is skipped.
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ -d "$REPO_ROOT/apps/api/node_modules" ]; then
  exports_of() {
    node --input-type=module -e \
      "import('@rogo/api-schemas').then(m=>console.log(Object.keys(m).sort().join(',')))"
  }
  host=$(cd "$REPO_ROOT/apps/api" && exports_of)
  container=$(docker exec -i -u node "$API_CONTAINER" sh -c \
    "cd /app/apps/api && node --input-type=module -e \"import('@rogo/api-schemas').then(m=>console.log(Object.keys(m).sort().join(',')))\"")

  if [ "$host" != "$container" ]; then
    echo "DRIFT: @rogo/api-schemas in $API_CONTAINER differs from the working tree." >&2
    echo "Missing in container: $(comm -23 <(tr ',' '\n' <<<"$host" | sort) <(tr ',' '\n' <<<"$container" | sort) | tr '\n' ' ')" >&2
    echo "Fix: pnpm --filter @rogo/api-schemas build   (then restart if the mount is absent)" >&2
    exit 1
  fi
else
  echo "stack-verify: skipping export-parity (no host-level node_modules — not a dev checkout)"
fi

echo "stack-verify: ok"
