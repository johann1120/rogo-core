#!/usr/bin/env bash
# Proves, on this box and before any deploy, that a FRESH worker container finds a browser for the
# repository's checks (prod CR-23; _plans/browser-provisioner-service.md).
#
#   scripts/browser-image-check.sh [--image-ref <git ref>] [--drop-baked]
#
# Builds the api image from --image-ref (default: the working tree), exports this checkout's HEAD
# as the governed worktree, installs it inside the container (Linux modules) and runs one web
# browser-mode spec through the real verification runner (apps/api/scripts/browser-check.ts) as
# the unprivileged `node` user with an empty home — what a fresh prod worker is.
# --drop-baked empties the image's baked browsers first: the runner itself must install them.
# Docker and network needed; a box script, never part of `pnpm check`.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
ref=''
drop=0
spec='src/change-requests/components/ApprovalRequest.browser.spec.tsx'
while [ $# -gt 0 ]; do
  case "$1" in
    --image-ref) ref=$2; shift 2 ;;
    --drop-baked) drop=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

work=$(mktemp -d "${TMPDIR:-/tmp}/browser-check.XXXXXX")
trap 'rm -rf "$work"' EXIT
context=$root
if [ -n "$ref" ]; then
  context=$work/context
  mkdir -p "$context"
  git -C "$root" archive "$ref" | tar -x -C "$context"
fi
tag=rogo-browser-check:$(date +%s)
echo "browser-check: building $tag from ${ref:-the working tree}"
docker build -q -f "$context/apps/api/Dockerfile" -t "$tag" "$context" > /dev/null

mkdir -p "$work/tree"
git -C "$root" archive HEAD | tar -x -C "$work/tree"
chmod -R a+rwX "$work"

drop_cmd=':'
if [ $drop -eq 1 ]; then drop_cmd='rm -rf "${PLAYWRIGHT_BROWSERS_PATH:-/nonexistent}"/*'; fi
status=0
# The runner's imports load env.ts, which refuses to start without the stack's keys; nothing here
# connects to any of them.
stub_env=(-e DATABASE_URL=postgres://none -e REDIS_URL=redis://none -e TEMPORAL_ADDRESS=none:7233
  -e AUTH0_ISSUER=https://none/ -e AUTH0_AUDIENCE=none -e WEB_ORIGIN=http://none
  -e HEALTH_TOKEN=browser-check-not-a-token -e WEBHOOK_RECONCILE_INTERVAL_MS=60000)
docker run --rm --entrypoint bash -u node -e HOME=/tmp/home -e DATA_DIR=/tmp/browser-check-data "${stub_env[@]}" \
  -v "$work/tree:/work" -v "$root/apps/api/scripts/browser-check.ts:/app/apps/api/scripts/browser-check.ts:ro" \
  "$tag" -c "set -e; mkdir -p /tmp/home; $drop_cmd
    cd /work && pnpm install --frozen-lockfile > /tmp/install.log 2>&1 || { tail -30 /tmp/install.log; exit 1; }
    cd /app/apps/api && pnpm exec tsx scripts/browser-check.ts /work '$spec'" || status=$?
docker rmi -f "$tag" > /dev/null 2>&1 || true
exit $status
