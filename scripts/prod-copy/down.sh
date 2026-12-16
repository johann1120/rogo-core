#!/usr/bin/env bash
# Removes the copy of prod (_plans/prod-copy-to-local.md 5.1): the `rogo-copy` project and its
# volumes, its tailnet origin, and `_copy/` (data, source, dumps). copy-baseline.json, beside
# `_copy/`, is kept. Refuses anything that is not the copy's (lib.sh's guard).
#
#   pnpm copy:down
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
. "$here/lib.sh"
ROOT="$(cd "$here/../.." && pwd)"

copy_guard
if [ -f "$COPY_DIR/copy.env" ]; then
  ( cd "$ROOT" && docker compose -p "$COPY_PROJECT" --env-file "$COPY_DIR/copy.env" \
      -f docker-compose.yml -f docker-compose.copy.yml --profile drive down -v --remove-orphans )
else
  # No env file left to interpolate the overlay with: the project by name, its volumes with it.
  docker compose -p "$COPY_PROJECT" down -v --remove-orphans 2>/dev/null || true
fi
if command -v tailscale >/dev/null; then
  tailscale serve --https="$COPY_HTTPS_PORT" off >/dev/null 2>&1 || true
fi
# Root-owned files a container wrote under the binds are removed from inside one.
if [ -d "$COPY_DIR" ]; then
  rm -rf "$COPY_DIR" 2>/dev/null ||
    docker run --rm -v "$COPY_PRODUCT_DIR:/p" alpine:3 rm -rf /p/_copy
fi
[ ! -e "$COPY_DIR" ] || copy_die "could not remove $COPY_DIR"
copy_say "down: $COPY_PROJECT removed, $COPY_DIR gone"
