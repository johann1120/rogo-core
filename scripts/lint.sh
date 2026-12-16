#!/usr/bin/env bash
# `pnpm lint`: biome, eslint, then the repo's own lints — every pass, even after a red one, so every
# eslint group writes its cache and every failure is reported in one run. The red passes are named
# at the end and the exit is non-zero when any was red (as `pnpm check` does for its stages,
# _plans/early-lint-and-lint-limits.md Phase 2).
#
# eslint keeps content-keyed caches under `.check-all/lint-cache/` (gitignored): an unchanged tree lints in
# seconds instead of minutes. Type-aware rules can go stale in that cache when a type changes in a
# file the cached file only imports, so the gates that must not trust it lint cold with
# ROGO_LINT_NO_CACHE=1: check:all, the build box and the deploy recipe
# (_plans/faster-check-gates.md, Phase 3).
set -euo pipefail
cd "$(dirname "$0")/.."

cache_root=.check-all/lint-cache
if [ "${ROGO_LINT_NO_CACHE:-}" = "1" ]; then
  # Cold runs use disposable caches and leave the developer's warm caches alone.
  cache_root=$(mktemp -d "${TMPDIR:-/tmp}/rogo-eslint.XXXXXX")
  trap 'rm -rf "$cache_root"' EXIT
fi

# Every pass runs, whatever the ones before it did; a red one is recorded and named at the end.
red=()
pass() {
  local name=$1
  shift
  "$@" || red+=("$name")
}

pass biome pnpm exec biome check .

# Type-aware lint retains TypeScript programs. Bound that memory by ending each
# process before the next tree; every path still uses the same root configuration.
# The final pass covers everything outside the three explicitly linted trees.
eslint_group() {
  local group=$1
  shift
  NODE_OPTIONS=--max-old-space-size=8192 pnpm exec eslint "$@" --max-warnings 0 \
    --no-warn-ignored --cache --cache-strategy content --cache-location "$cache_root/$group.cache"
}
pass eslint:api-src eslint_group api-src apps/api/src
pass eslint:api-test eslint_group api-test apps/api/test
pass eslint:web eslint_group web apps/web
pass eslint:remaining eslint_group remaining . --ignore-pattern 'apps/api/src/**' \
  --ignore-pattern 'apps/api/test/**' --ignore-pattern 'apps/web/**'
pass lint:style pnpm lint:style
pass lint:no-product-management pnpm lint:no-product-management
pass lint:skills pnpm lint:skills

if [ "${#red[@]}" -gt 0 ]; then
  echo "lint: ${#red[@]} red pass(es): ${red[*]}" >&2
  exit 1
fi
