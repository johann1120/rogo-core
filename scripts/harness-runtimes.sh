#!/usr/bin/env bash
# install | verify — every harness runtime under harness-runtimes/ (README there).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mode="${1:-}"
case "$mode" in
  install|verify) ;;
  *) echo "usage: $0 install|verify" >&2; exit 2 ;;
esac

for dir in "$root"/harness-runtimes/*/; do
  [ -f "$dir/package.json" ] || continue
  id="$(basename "$dir")"
  case "$mode" in
    install)
      echo "harness-runtimes: installing $id"
      # From scratch: pnpm does not apply a patch (`patchedDependencies`) to a
      # node_modules installed before it, and a forced reinstall breaks dsh's
      # plugin links. An image always installs from scratch anyway.
      rm -rf "$dir/node_modules"
      (cd "$dir" && pnpm install --frozen-lockfile)
      if [ -x "$dir/install.sh" ]; then "$dir/install.sh"; fi
      ;;
    verify)
      (cd "$dir" && pnpm install --frozen-lockfile --lockfile-only >/dev/null) \
        || { echo "harness-runtimes: $id — lockfile is not in step with its manifest" >&2; exit 1; }
      ;;
  esac
done
