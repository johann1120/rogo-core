#!/usr/bin/env bash
# The ONE boot sequence for the api image (architecture-review Phase 2).
#
# Every container start — dev stack, e2e stack, and (Phase 4) the worker —
# brings the database to the code before the process starts:
#
#   0. as root only (the built image starts as root; Dockerfile.dev's does not):
#      make the SOURCE_ROOT / DATA_DIR mountpoints `node`-owned, then re-exec
#      this script as `node` — every step below runs as `node`
#   1. prisma migrate deploy   — schema = migrations/ (idempotent)
#   2. prisma generate         — client = schema (the bind-mounted prisma/ may
#                                be newer than the one baked into the image)
#   3. prisma/seed.ts          — code-owned rows (activities, step tables,
#                                default agents) upserted; operator data
#                                untouched (see the seed's header)
#   4. scripts/grafana-role.ts — Grafana's read-only role gets its login from
#                                GRAFANA_ROGO_RO_PASSWORD (nothing when unset);
#                                never stops the container
#   5. exec "$@"               — the compose `command`
#
# `set -e`: any step failing stops the container with that step's output as
# the last thing in `docker logs`, instead of a server that boots against a
# schema it does not have. There is no "skip" flag on purpose — a stack that
# did not run this is not a stack that matches the code.
set -euo pipefail

# 0. Mountpoints, from the container's own env (image-oriented-deploy.md, Phase 3),
# so one image fits every environment. A folder Docker creates for a mount — the
# source volume's root when it is new, every folder between it and a bind nested
# inside it (`<SOURCE_ROOT>/<customer>/<product>/_<env>/data`) — is root-owned,
# and the api's first clone under that customer fails EACCES (Dockerfile.dev, at
# its end, has the whole story). Made `node`-owned here: SOURCE_ROOT, DATA_DIR and,
# when DATA_DIR sits inside SOURCE_ROOT, every folder between the two. Never
# recursive — these are mountpoints, not their contents. A bind of a macOS folder
# (OrbStack) takes the chown as a no-op and is writable anyway.
if [ "$(id -u)" = 0 ]; then
  src="${SOURCE_ROOT:-/data/rogo/source}" && src="${src%/}"
  data="${DATA_DIR:-/data/rogo}" && data="${data%/}"
  mkdir -p "$src" "$data"
  chown node:node "$src" "$data"
  case "$data" in "$src"/?*)
    d="$(dirname "$data")"
    while [ "$d" != "$src" ] && [ "$d" != / ]; do chown node:node "$d"; d="$(dirname "$d")"; done ;;
  esac

  # Drop to `node` and run this script again from the top. The groups are node's
  # own plus every supplementary gid Docker gave this root process — `group_add`,
  # the box's docker group (ROGO_DOCKER_GID) for the socket. `--init-groups` would
  # lose those: it reads /etc/group, which does not know them. Docker lists root's
  # own gid 0 once by default; that one entry is not passed on, so `node` joins
  # the root group only when `group_add` names it.
  groups="$(id -G node | tr ' ' ',')"
  root_seen=0
  supplementary="$(sed -n 's/^Groups:[[:space:]]*//p' /proc/self/status)"
  for g in $supplementary; do
    if [ "$g" = 0 ] && [ "$root_seen" = 0 ]; then root_seen=1; continue; fi
    case ",$groups," in *",$g,"*) ;; *) groups="$groups,$g" ;; esac
  done
  # Docker set HOME for root; `node`'s is its own (Claude Code, git, pnpm read it).
  if [ "${HOME:-/root}" = /root ]; then export HOME=/home/node; fi
  export USER=node LOGNAME=node
  exec setpriv --reuid=node --regid=node --groups="$groups" "$0" "$@"
fi

cd /app/apps/api

# The compose env sets NODE_OPTIONS=--inspect for the dev server; the one-shot
# node processes below must not bind that port first.
run() {
  echo "entrypoint: $*"
  NODE_OPTIONS='' "$@"
}

run pnpm exec prisma migrate deploy
run pnpm exec prisma generate
run pnpm exec tsx prisma/seed.ts
# The one step allowed to fail: Grafana's login is not the stack's to wait on
# (_plans/cr-retro/run-audit-service.md, 4.1). The script itself exits 0.
run pnpm exec tsx scripts/grafana-role.ts || echo "entrypoint: grafana-role failed, carrying on"

cd /app
echo "entrypoint: exec $*"
exec "$@"
