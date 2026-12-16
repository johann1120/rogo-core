#!/usr/bin/env bash
# preview-deploy plan — the LOCAL deploy variant: for a repo whose preview
# target is wherever the worker ITSELF runs (today: mac02, which runs
# Rogo itself). No ssh, no rsync, no dedicated restricted user —
# the code never moves (the worker already has the CR's worktree checked
# out locally, at $PWD) and the preview runs on the worker's own Docker
# socket (docker-compose.override.yml: worker gets the host's
# /var/run/docker.sock, read-write, and the `node` user joins the group
# that owns it — this dev box only; a real Linux docker install needs the
# entrypoint to align the group dynamically, not done yet).
#
# The port and container name are resolved ONCE, in code, by
# derivePreviewSlot — this script reads them from env, it never computes
# either itself:
#
#   ROGO_PREVIEW_PORT, ROGO_PREVIEW_CONTAINER   — the slot
#   ROGO_STACK, ROGO_CR_NUMBER                  — whose it is: the container is
#   ROGO_CR_ID, ROGO_REPO_ID (when known)          labelled rogo.stack / rogo.cr
#                                                  / rogo.cr-id / rogo.repo-id
#                                                  (box-disk-maintenance 5.3),
#                                                  and a same-named container
#                                                  is replaced only when its
#                                                  rogo.stack is this stack's.
#                                                  The ids are left off, never
#                                                  invented, when Rogo could
#                                                  not resolve the CR.
#
# The preview mounts the CR's WORKTREE and nothing else (`-v "$PWD:$PWD"`,
# D9). $PWD is that worktree — the handler runs this script with the worktree
# as its cwd — and host path == container path throughout, so no translation is
# needed. It used to mount the worker's whole data volume, which handed a
# preview of one CR every other CR's checkout, every other product's source and
# the environment's runtime state.
#   PREVIEW_URL_HOST                            — what the browser resolves.
#                                                  From `_rogo/deploy.yaml`'s
#                                                  `env` when the repo sets it;
#                                                  otherwise the worker's own
#                                                  ROGO_PREVIEW_URL_HOST — the
#                                                  BOX's name belongs in the
#                                                  box's env file, never in a
#                                                  repo (repo-management R16).
#                                                  Told, not guessed: neither
#                                                  set → refuse.
#   PREVIEW_PASS_ENV                            — from `_rogo/deploy.yaml`'s
#   ROGO_PREVIEW_REPO_ENV                          `env`: space-separated names
#                                                  handed into the container,
#                                                  each `-e NAME` when it is
#                                                  set. This script's env is
#                                                  the worker's whole env, so a
#                                                  name passes only when it is
#                                                  a key of the repo's own
#                                                  `env` — ROGO_PREVIEW_REPO_ENV,
#                                                  which the deployer sets
#                                                  after that env, so the repo
#                                                  cannot widen it — matches
#                                                  ^[A-Z][A-Z0-9_]*$ and is not
#                                                  ROGO_*. Any other name
#                                                  refuses the deploy, named.
#
# Every preview gets `host.docker.internal` (host-gateway), so it can reach a
# service on its own box by one name, on OrbStack and on Linux alike — the box's
# name stays out of the repo (repo-management R16).
#
# Must print `PREVIEW_URL=<url>` on the LAST stdout line — that is the whole
# of the contract the preview_deploy handler reads back.
set -euo pipefail

PREVIEW_URL_HOST="${PREVIEW_URL_HOST:-${ROGO_PREVIEW_URL_HOST:-}}"
: "${ROGO_PREVIEW_PORT:?}" "${ROGO_PREVIEW_CONTAINER:?}" "${ROGO_STACK:?}" "${ROGO_CR_NUMBER:?}"
: "${PREVIEW_URL_HOST:?neither _rogo/deploy.yaml env.PREVIEW_URL_HOST nor ROGO_PREVIEW_URL_HOST (the worker env) is set}"

labels=(--label "rogo.stack=${ROGO_STACK}" --label "rogo.cr=${ROGO_CR_NUMBER}")
if [ -n "${ROGO_CR_ID:-}" ]; then labels+=(--label "rogo.cr-id=${ROGO_CR_ID}"); fi
if [ -n "${ROGO_REPO_ID:-}" ]; then labels+=(--label "rogo.repo-id=${ROGO_REPO_ID}"); fi

# The pass-through: every name checked before anything is touched, so a bad one
# refuses the whole deploy. `-e NAME` (no value) hands docker this script's own
# value; a name the repo lists but does not set is left out.
pass_env=()
read -r -d '' -a pass_names <<<"${PREVIEW_PASS_ENV:-}" || true
for name in "${pass_names[@]+"${pass_names[@]}"}"; do
  if ! [[ "$name" =~ ^[A-Z][A-Z0-9_]*$ ]]; then
    echo "preview-deploy (local): PREVIEW_PASS_ENV: '${name}' is not a variable name (^[A-Z][A-Z0-9_]*\$); refusing" >&2
    exit 1
  fi
  case "$name" in
    ROGO_*)
      echo "preview-deploy (local): PREVIEW_PASS_ENV: ${name} is Rogo's own (ROGO_*), never a preview's; refusing" >&2
      exit 1
      ;;
  esac
  case " ${ROGO_PREVIEW_REPO_ENV:-} " in
    *" ${name} "*) ;;
    *)
      echo "preview-deploy (local): PREVIEW_PASS_ENV: ${name} is not a key of _rogo/deploy.yaml's env; refusing" >&2
      exit 1
      ;;
  esac
  if [ -n "${!name+set}" ]; then pass_env+=(-e "$name"); fi
done

# A redeploy replaces this CR's earlier container — but only one this stack
# labelled. The name carries no stack, so the same name can be another stack's
# preview (local and develop number their CRs independently): that one is left
# alone and the deploy fails, out loud, rather than clobbering it.
name_filter="name=^/${ROGO_PREVIEW_CONTAINER}\$"
ours="$(docker ps -aq --filter "$name_filter" --filter "label=rogo.stack=${ROGO_STACK}")"
if [ -n "$ours" ]; then
  docker rm -f "$ours" >/dev/null
elif [ -n "$(docker ps -aq --filter "$name_filter")" ]; then
  echo "preview-deploy (local): a container named ${ROGO_PREVIEW_CONTAINER} exists but is not labelled rogo.stack=${ROGO_STACK}; leaving it alone" >&2
  exit 1
fi

echo "preview-deploy (local): starting ${ROGO_PREVIEW_CONTAINER} on port ${ROGO_PREVIEW_PORT}"
docker run -d --name "$ROGO_PREVIEW_CONTAINER" "${labels[@]}" \
  -p "${ROGO_PREVIEW_PORT}:${ROGO_PREVIEW_PORT}" \
  --add-host host.docker.internal:host-gateway \
  "${pass_env[@]+"${pass_env[@]}"}" \
  -e "PORT=${ROGO_PREVIEW_PORT}" \
  -v "$PWD:$PWD" \
  -w "$PWD" \
  node:24.22.2 sh -c 'npm ci && npm run build && npm start'

echo "PREVIEW_URL=http://${PREVIEW_URL_HOST}:${ROGO_PREVIEW_PORT}"
