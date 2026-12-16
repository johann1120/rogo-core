#!/usr/bin/env bash
# preview-deploy plan, Phase 4 — the deploy command a repo's committed
# `_rogo/deploy.yaml` `command` points at. Runs in the WORKER container (cwd =
# the CR's worktree, via ChildProcessPreviewDeployer). Rsyncs the worktree to
# the preview target over ssh — a dedicated `rogo-preview` key + known_hosts
# under $DATA_DIR/preview/, never the operator's own — then asks the
# target's forced receiver (preview-receiver.sh) to (re)start it.
#
# The port and container name are resolved ONCE, in code, by
# derivePreviewSlot — this script reads them from env, it never computes
# either itself:
#
#   ROGO_CR_NUMBER, ROGO_CR_SLUG, ROGO_BRANCH, ROGO_REPO_NAME  — CR facts
#   ROGO_PREVIEW_PORT, ROGO_PREVIEW_CONTAINER                  — the slot
#   PREVIEW_SSH_HOST, PREVIEW_URL_HOST                         — _rogo/deploy.yaml's `env` key
#
# Must print `PREVIEW_URL=<url>` on the LAST stdout line — that is the whole
# of the contract the preview_deploy handler reads back.
set -euo pipefail

: "${ROGO_REPO_NAME:?}" "${ROGO_PREVIEW_PORT:?}" "${ROGO_PREVIEW_CONTAINER:?}"
: "${PREVIEW_SSH_HOST:?}" "${PREVIEW_URL_HOST:?}"

DATA_DIR="${DATA_DIR:-/data/rogo}"
KEY="$DATA_DIR/preview/rogo-preview"
KNOWN_HOSTS="$DATA_DIR/preview/known_hosts"
SSH_CMD="ssh -i $KEY -o UserKnownHostsFile=$KNOWN_HOSTS -o BatchMode=yes"
TARGET="rogo-preview@${PREVIEW_SSH_HOST}"

echo "preview-deploy: rsyncing worktree -> ${TARGET}:~/rogo-preview/${ROGO_REPO_NAME}/"
rsync -az --delete \
  --exclude node_modules --exclude .git --exclude _rogo/change-requests \
  -e "$SSH_CMD" \
  ./ "${TARGET}:~/rogo-preview/${ROGO_REPO_NAME}/"

echo "preview-deploy: starting ${ROGO_PREVIEW_CONTAINER} on port ${ROGO_PREVIEW_PORT}"
$SSH_CMD "$TARGET" "${ROGO_REPO_NAME} ${ROGO_PREVIEW_CONTAINER} ${ROGO_PREVIEW_PORT}"

echo "PREVIEW_URL=http://${PREVIEW_URL_HOST}:${ROGO_PREVIEW_PORT}"
