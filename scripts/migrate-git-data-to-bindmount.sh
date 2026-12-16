#!/usr/bin/env bash
# Migrate the `git_data` named volume to the host bind-mount at /data/rogo.
#
# Why this exists: bare clones and worktrees live in the volume. Flipping
# ROGO_GIT_DATA=/data/rogo without copying first abandons every one of them —
# `worktreeExists` then returns false for every in-flight change request and
# the pipeline silently thinks nothing has ever been built.
#
# The destination path is NOT configurable. `git worktree add` writes an
# ABSOLUTE `gitdir:` pointer into each worktree's `.git` file, and the bare's
# `worktrees/<n>/gitdir` points back just as absolutely. Landing this tree
# anywhere but /data/rogo gives an SSH session a directory where `git status`
# fails outright. See _plans/vscode-remote-sessions.md Phase 1.
#
# Non-destructive: the volume is copied, never removed. Rollback is unsetting
# ROGO_GIT_DATA. Keep the volume until a full CR has run green on the bind-mount.
#
#   Usage: scripts/migrate-git-data-to-bindmount.sh [--project <name>] [--force]
set -euo pipefail

DEST=/data/rogo
PROJECT=rogo
FORCE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) PROJECT="$2"; shift 2 ;;
    --force)   FORCE=1; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

VOLUME="${PROJECT}_git_data"

die() { echo "✗ $*" >&2; exit 1; }
say() { echo "→ $*"; }

command -v docker >/dev/null || die "docker not found"
docker volume inspect "$VOLUME" >/dev/null 2>&1 \
  || die "volume '$VOLUME' does not exist — wrong --project? (\`docker volume ls\`)"

# The api must be stopped: copying a bare clone while git is mid-write in it
# yields a torn index that only shows up as a corrupt object days later.
if docker compose -p "$PROJECT" ps --status running --services 2>/dev/null | grep -qx api; then
  die "the api container is running — stop it first: docker compose -p $PROJECT stop api"
fi

if [[ -e "$DEST" ]] && [[ -n "$(ls -A "$DEST" 2>/dev/null || true)" ]] && [[ "$FORCE" -eq 0 ]]; then
  die "$DEST already exists and is not empty — inspect it, then re-run with --force"
fi

say "creating $DEST"
sudo mkdir -p "$DEST"

# `cp -a` inside a throwaway container, so ownership/mode/timestamps survive and
# no host-side tar/uid translation gets involved. `/.` copies the CONTENTS.
say "copying $VOLUME → $DEST"
docker run --rm \
  -v "${VOLUME}:/from:ro" \
  -v "${DEST}:/to" \
  alpine:3 sh -c 'cp -a /from/. /to/ && echo "  copied $(du -sh /to | cut -f1)"'

# `prompts` is a nested read-only mount inside DATA_DIR. Docker recreates it as
# the mountpoint on every `up`; a stale copy of it on the host shadows nothing
# but confuses anyone reading the tree, so drop it if the copy brought one over.
if [[ -d "$DEST/prompts" ]]; then
  say "clearing the copied prompts/ mountpoint (docker re-creates it)"
  sudo rm -rf "${DEST:?}/prompts"
  sudo mkdir -p "$DEST/prompts"
fi

say "verifying"
BARES=$(sudo find "$DEST" -maxdepth 6 -type d -name bare | wc -l | tr -d ' ')
WTS=$(sudo find "$DEST" -maxdepth 7 -type d -name 'cr-*' -path '*/worktrees/*' | wc -l | tr -d ' ')
echo "  bare clones: $BARES"
echo "  worktrees:   $WTS"
[[ "$BARES" -gt 0 ]] || echo "  ⚠ no bare clones found — was the volume empty?"

cat <<MSG

✓ copied. The volume is untouched; this is reversible.

Next:
  1. scripts/provision-git-group.sh     # ownership so dev accounts can write
  2. put these in .env:
       ROGO_GIT_DATA=/data/rogo
       ROGO_GIT_GID=<gid printed by step 1>
       ROGO_UMASK=002
  3. docker compose -p $PROJECT up -d api
  4. run a full CR green BEFORE you \`docker volume rm $VOLUME\`.

Rollback: remove ROGO_GIT_DATA from .env and restart the api.
MSG
