#!/usr/bin/env bash
# The `stop` for `deploy-local.sh`'s preview (box-disk-maintenance 5.4): a repo
# whose `_rogo/deploy.yaml` names deploy-local.sh as `command` names this as
# `stop`, and the CR's worktree cleanup runs it when the CR ends — with the
# same cwd, slot and env the deploy got.
#
#   ROGO_PREVIEW_CONTAINER   the CR's container name (the slot)
#   ROGO_STACK               this stack's compose project
#
# A preview's name carries no stack — local and develop share one Docker
# daemon and number their CRs independently — so the container is removed
# only when its name AND its `rogo.stack` label are this stack's. A same-named
# container of another stack, or one with no label, is left alone and said so.
# Idempotent: a preview already gone is not an error.
set -euo pipefail

: "${ROGO_PREVIEW_CONTAINER:?}" "${ROGO_STACK:?}"

name_filter="name=^/${ROGO_PREVIEW_CONTAINER}\$"
ours="$(docker ps -aq --filter "$name_filter" --filter "label=rogo.stack=${ROGO_STACK}")"
if [ -n "$ours" ]; then
  docker rm -f "$ours" >/dev/null
  echo "preview-stop (local): ${ROGO_PREVIEW_CONTAINER} removed"
elif [ -n "$(docker ps -aq --filter "$name_filter")" ]; then
  echo "preview-stop (local): ${ROGO_PREVIEW_CONTAINER} is not labelled rogo.stack=${ROGO_STACK}; left alone"
else
  echo "preview-stop (local): ${ROGO_PREVIEW_CONTAINER} already gone"
fi
