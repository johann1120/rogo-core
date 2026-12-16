#!/usr/bin/env bash
# Runs one of the `apps/api/scripts/cr-*.ts` harnesses INSIDE a running Rogo
# api container — `pnpm cr:test`, `cr:drive`, `cr:timing`, `cr:seed` and
# `delivery:bench` all come through here (_plans/local-and-dev-stack-split.md, Phase 3).
#
#   scripts/cr-exec.sh [--refresh-worker] <script.ts> [args...]
#
# Which stack, by `ROGO_CR_ENV`:
#
#   develop   (the default) the deployed develop environment
#             (docker-compose.develop.yml), so a run exercises a COMMITTED SHA
#             instead of whatever is dirty in the working tree. That is the
#             whole point of that environment, and it is the default for two
#             reasons: a run takes tens of minutes, and on the hot-reloaded
#             local stack any edit landing in the tree meanwhile — another
#             session's included — restarts the api underneath it; and the
#             rig's GitHub App points at develop's webhook path, so local
#             receives no deliveries and converges only on the reconcile timer.
#   local     the editing clone's own stack, hot-reloaded from the working
#             tree — `docker compose exec` with no flags, so it resolves the
#             clone's `.env` and reaches whatever project that names. Its
#             compose project is `rogo-local`. Opt in with
#             `ROGO_CR_ENV=local` while changing the pipeline, when running
#             the edit you just made is the point.
#   copy      the throwaway copy of a production instance (`pnpm copy:from
#             prod`, compose project `rogo-copy`, docker-compose.copy.yml) —
#             its api container `rogo-core-copy-api-1`. It runs the working tree
#             like local, on prod's data, inert: no worker unless the copy was
#             made `--drive`, so this is for the read-only harnesses
#             (`delivery:bench`, `cr:timing`), never a run. `copy:down` removes it.
#
# For develop and copy it is `docker exec <container>`, NOT `docker compose …
# exec`, and that is deliberate. Compose resolves the entire project model for
# an `exec` just as it does for an `up`, so every `${VAR:?}` in
# docker-compose.develop.yml (ROGO_GIT_DATA, DEVELOP_ORIGIN,
# SHARED_COMPOSE_PROJECT, …) would have to be set or the command dies before it
# reaches the container — and those live in the environment's `product.env`
# under the deployer's config root, which a script committed in this repo
# cannot name. The copy's live in its generated `_copy/copy.env`, which only
# scripts/prod-copy/copy.sh hands to compose. `docker exec` needs no project
# model at all. `scripts/e2e-stack.sh`'s seed step (`stack_seed`) already
# addresses the e2e stack's containers this way, for this reason.
#
# `ROGO_API_URL` is container-INTERNAL (the api's own port inside its own
# network), so it is the same string on every stack; only published host ports
# differ, and nothing here touches one.

set -euo pipefail

REFRESH_WORKER=0
if [ "${1:-}" = "--refresh-worker" ]; then REFRESH_WORKER=1; shift; fi
[ $# -ge 1 ] || { echo "usage: $0 [--refresh-worker] <script.ts> [args...]" >&2; exit 2; }

SCRIPT="$1"; shift

case "${ROGO_CR_ENV:-develop}" in
  local|dev)   # `dev` accepted as the old spelling of `local`
    if [ "$REFRESH_WORKER" -eq 1 ]; then
      # The worker is not watched: a workflow or activity edit reaches it only
      # on a restart, and that restart must follow a green `pnpm test:replay`
      # (CLAUDE.md, "Workflow code edits"), which the caller runs first.
      docker compose restart worker
      docker compose up -d --wait --wait-timeout 120 worker
    fi
    exec docker compose exec -T \
      -e NODE_OPTIONS= -e ROGO_API_URL=http://127.0.0.1:4500/api \
      api pnpm --filter @rogo/api exec tsx "scripts/$SCRIPT" "$@"
    ;;
  develop)
    # No worker refresh here even when asked: develop runs a BUILT IMAGE at a
    # SHA, so restarting its worker picks up nothing that `rogo-deploy shyfox/rogo-core develop`
    # has not already installed. The deploy is what refreshes the code, which
    # is the reason the environment exists.
    if [ "$REFRESH_WORKER" -eq 1 ]; then
      echo "cr-exec: develop runs a built image — a deploy refreshes the worker, not a restart" >&2
    fi
    container="${ROGO_CR_CONTAINER:-rogo-core-develop-api-develop-1}"
    if [ "$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null)" != true ]; then
      echo "cr-exec: $container is not running — deploy the develop environment first:" >&2
      echo "cr-exec:   rogo-deploy shyfox/rogo-core develop" >&2
      echo "cr-exec: (override the container name with ROGO_CR_CONTAINER)" >&2
      exit 1
    fi
    # `-u node`: the built image starts as root and its entrypoint drops to
    # `node`, so an exec without it is root — and the seeds a run captures
    # under DATA_DIR would be root's, unwritable to the worker.
    exec docker exec -i -u node \
      -e NODE_OPTIONS= -e ROGO_API_URL=http://127.0.0.1:4500/api \
      "$container" pnpm --filter @rogo/api exec tsx "scripts/$SCRIPT" "$@"
    ;;
  copy)
    # No worker refresh: the copy's worker runs only under `--drive`, and a
    # restart of it is `pnpm copy:drive`'s, never a harness's.
    if [ "$REFRESH_WORKER" -eq 1 ]; then
      echo "cr-exec: the copy's worker is started by pnpm copy:drive, not by a restart" >&2
    fi
    container="${ROGO_CR_CONTAINER:-rogo-core-copy-api-1}"
    if [ "$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null)" != true ]; then
      echo "cr-exec: $container is not running — make the copy of prod first:" >&2
      echo "cr-exec:   pnpm copy:from prod" >&2
      echo "cr-exec: (override the container name with ROGO_CR_CONTAINER)" >&2
      exit 1
    fi
    # `-u node`, as for develop: the image's user is `node` already, and saying
    # so keeps anything a harness writes under DATA_DIR the worker's.
    exec docker exec -i -u node \
      -e NODE_OPTIONS= -e ROGO_API_URL=http://127.0.0.1:4500/api \
      "$container" pnpm --filter @rogo/api exec tsx "scripts/$SCRIPT" "$@"
    ;;
  *)
    echo "cr-exec: unknown ROGO_CR_ENV '${ROGO_CR_ENV:-}' — use local, develop or copy" >&2
    exit 2
    ;;
esac
