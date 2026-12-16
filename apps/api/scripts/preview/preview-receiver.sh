#!/usr/bin/env bash
# preview-deploy plan, Phase 4 — installed on the preview target (e.g. mac02) as
# the FORCED command for the dedicated `rogo-preview` ssh key:
#
#   command="~/preview-receiver.sh",no-port-forwarding,no-agent-forwarding,no-pty,from="<cidr>"
#
# Every session that key opens runs THIS script — deploy-ssh.sh's rsync
# transfer and its "start" trigger both land here, one script, one key,
# distinguished by $SSH_ORIGINAL_COMMAND (what the client actually asked
# for; the forced command replaces what it would otherwise have run):
#
#   - an `rsync --server` invocation IS the file transfer itself — exec it
#     unchanged. This is the standard restricted-rsync-over-ssh pattern: the
#     key can copy a tree to the one destination rsync's own protocol
#     addresses, nothing else.
#   - anything else is read as `<repo> <container> <port>` (deploy-ssh.sh's
#     second, "start" session) and (re)starts that one container.
#
# One script, every target and every CR — only PREVIEW_SSH_HOST /
# PREVIEW_URL_HOST / PREVIEW_PORT_BASE change when a repo's target moves.
set -euo pipefail

cmd="${SSH_ORIGINAL_COMMAND:-}"

case "$cmd" in
  rsync\ --server*)
    # Word-splitting the client's own rsync invocation is the point — this
    # key's only other privilege besides the start trigger below.
    # shellcheck disable=SC2086
    exec $cmd
    ;;
esac

read -r repo container port <<<"$cmd"
if [[ -z "$repo" || -z "$container" || -z "$port" ]]; then
  echo "preview-receiver: expected '<repo> <container> <port>', got: $cmd" >&2
  exit 1
fi

tree="$HOME/rogo-preview/$repo"
if [[ ! -d "$tree" ]]; then
  echo "preview-receiver: no tree at $tree — the rsync transfer must run before start" >&2
  exit 1
fi

# Restart by container name/port, not a pid file — no GNU-vs-BSD ps/kill
# divergence across targets, and no cross-CR collision since both are
# per-CR (derivePreviewSlot). A generic node image, not the app's own
# production build: a preview is an arbitrary client repo whose build the
# pipeline does not own.
docker rm -f "$container" >/dev/null 2>&1 || true
docker run -d --name "$container" -p "${port}:${port}" -e "PORT=${port}" \
  -v "$tree:/app" -w /app node:24.22.2 sh -c 'npm ci && npm run build && npm start'

echo "preview-receiver: started $container on port $port"
