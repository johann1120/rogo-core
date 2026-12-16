#!/usr/bin/env bash
# Ownership model for the /data/rogo host bind-mount, so a developer SSHed into
# the Rogo box can actually write in a worktree the api container created.
#
# The problem: the api runs as `node`, uid 1000 (apps/api/Dockerfile.dev). Under
# a bind-mount every file it writes is owned by host uid 1000 with the default
# 022 mask — mode 644, group-read-only. A dev account at uid 1001+ can read the
# worktree and change nothing in it.
#
# The model, three parts that only work together:
#   1. a shared group (`rogo-git`) containing every dev AND host uid 1000
#   2. setgid on every directory, so new files INHERIT that group instead of
#      the creator's primary group
#   3. umask 002 on both sides — ROGO_UMASK=002 for the api container, and
#      the same for the dev's login shell — so new files are group-WRITABLE
#
# Drop any one and it fails in a way that looks like a permissions bug at the
# worst possible moment: 1 alone gives group-read, 2 alone gives the wrong group
# on anything new, 3 alone does nothing because the group is wrong anyway.
#
# Linux only — this is the server box, not a dev Mac. Idempotent.
#
#   Usage: sudo scripts/provision-git-group.sh [--dir /data/rogo] [--group rogo-git] [--add-user <name>]...
set -euo pipefail

DIR=/data/rogo
GROUP=rogo-git
USERS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)      DIR="$2"; shift 2 ;;
    --group)    GROUP="$2"; shift 2 ;;
    --add-user) USERS+=("$2"); shift 2 ;;
    -h|--help)  sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

die() { echo "✗ $*" >&2; exit 1; }
say() { echo "→ $*"; }

[[ "$(uname -s)" == "Linux" ]] || die "Linux only — run this on the Rogo box"
[[ "$(id -u)" -eq 0 ]] || die "run with sudo"
[[ -d "$DIR" ]] || die "$DIR does not exist — run scripts/migrate-git-data-to-bindmount.sh first"

if getent group "$GROUP" >/dev/null; then
  say "group $GROUP exists"
else
  say "creating group $GROUP"
  groupadd "$GROUP"
fi
GID=$(getent group "$GROUP" | cut -d: -f3)

# The container user is uid 1000 by NUMBER, not by name — the host's uid 1000
# is whatever account happens to hold it, and may not exist at all.
CONTAINER_UID=1000
HOST_OWNER=$(getent passwd "$CONTAINER_UID" | cut -d: -f1 || true)
if [[ -n "$HOST_OWNER" ]]; then
  say "adding host uid $CONTAINER_UID ($HOST_OWNER) to $GROUP"
  usermod -aG "$GROUP" "$HOST_OWNER"
else
  say "no host account holds uid $CONTAINER_UID — nothing to add"
  say "  (the container joins the group via compose \`group_add\`, not via /etc/passwd)"
fi

for u in "${USERS[@]:-}"; do
  [[ -n "$u" ]] || continue
  id "$u" >/dev/null 2>&1 || die "no such user: $u"
  say "adding $u to $GROUP"
  usermod -aG "$GROUP" "$u"
done

say "chgrp -R $GROUP $DIR"
chgrp -R "$GROUP" "$DIR"

# 2775 on dirs: setgid, so anything created inside inherits $GROUP.
# 664 on files: group-writable, matching what umask 002 will produce from here on.
say "setgid + group-write on $DIR (this walks the whole tree)"
find "$DIR" -type d -exec chmod 2775 {} +
find "$DIR" -type f -exec chmod 664 {} +
# Except anything already executable — git hooks, and the fixture scripts.
find "$DIR" -type f -perm -u+x -exec chmod 775 {} +

cat <<MSG

✓ $DIR is now $GROUP-writable, setgid, gid=$GID

Put these in the api's .env — all three, or the model is incomplete:
  ROGO_GIT_DATA=/data/rogo
  ROGO_GIT_GID=$GID
  ROGO_UMASK=002

And in each dev's login shell (~/.bashrc or /etc/profile.d/rogo-umask.sh):
  umask 002

Group membership only takes effect on a NEW login — an already-open SSH
session keeps the groups it started with. Re-login before concluding it is broken.
MSG
