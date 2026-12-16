#!/usr/bin/env bash
# `pnpm review:bench` — the review bench (apps/api/scripts/review-bench.ts) inside the local api
# container, which has the subscriptions the judge runs on (as `pnpm repeat:test`).
#
# The container does not mount this clone's git history, and the bench checks every design's base
# SHA out of it. So the clone's branches are first fetched into a bare mirror under the stack's
# DATA_DIR — the same path on the host and in the container — and the bench is pointed at it
# (ROGO_BENCH_REPO). Its report is written to a staging folder there too and copied back into this
# clone's `.review-bench/` (unless `--out` names a folder of its own, as the container sees it).
#
#   pnpm review:bench -- --check gate-today [--runs N] [--design <id>] [--out <dir>] [--corpus <dir>]
#
# `--corpus` names a corpus folder on this clone — from its root (`apps/api/test/fixtures/review-
# bench-hld`), from apps/api (`test/fixtures/review-bench-hld`) or absolute — and is handed to the
# container as the container sees it: only `apps/api/test/fixtures/` is mounted there, so a folder
# anywhere else is refused here rather than missed in there.

set -euo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"

data_dir="$(docker compose exec -T api printenv DATA_DIR | tr -d '\r')"
[ -n "$data_dir" ] || { echo "review-bench: the local api container has no DATA_DIR — is the stack up?" >&2; exit 1; }

mirror="$data_dir/review-bench/rogo-mvp.git"
if [ ! -d "$mirror" ]; then
  mkdir -p "$(dirname "$mirror")"
  git clone --quiet --bare --no-local "$root" "$mirror"
fi
# Every branch, the remote-tracking ones included: a corpus commit sits on a CR's feature branch.
git -C "$mirror" fetch --quiet --prune "$root" \
  '+refs/heads/*:refs/heads/*' '+refs/remotes/origin/*:refs/remotes/origin/*'

# A corpus folder on this clone, as the container sees it (the fixtures mount, docker-compose.yml).
fixtures="$root/apps/api/test/fixtures"
container_corpus() {
  local given="$1" host=""
  for candidate in "$given" "$root/$given" "$root/apps/api/$given"; do
    if [ -d "$candidate" ]; then host="$(cd "$candidate" && pwd -P)"; break; fi
  done
  [ -n "$host" ] || { echo "review-bench: no corpus folder $given" >&2; return 1; }
  case "$host/" in
    "$(cd "$fixtures" && pwd -P)/"*) echo "/app/apps/api/test/fixtures${host#"$(cd "$fixtures" && pwd -P)"}" ;;
    *) echo "review-bench: $given is not under apps/api/test/fixtures/, the only folder the api container mounts" >&2; return 1 ;;
  esac
}
args=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --corpus) [ "$#" -ge 2 ] || { echo "review-bench: --corpus needs a folder" >&2; exit 2; }
      corpus="$(container_corpus "$2")" || exit 2
      args+=(--corpus "$corpus"); shift 2 ;;
    --corpus=*) corpus="$(container_corpus "${1#--corpus=}")" || exit 2
      args+=(--corpus "$corpus"); shift ;;
    *) args+=("$1"); shift ;;
  esac
done

staging="$data_dir/review-bench/out-$$"
trap 'rm -rf "$staging"' EXIT

status=0
docker compose exec -T -e NODE_OPTIONS= -e LOG_LEVEL=warn \
  -e ROGO_BENCH_REPO="$mirror" -e ROGO_BENCH_OUT="$staging" \
  api pnpm --filter @rogo/api exec tsx scripts/review-bench.ts ${args[@]+"${args[@]}"} || status=$?

if [ -d "$staging" ]; then
  mkdir -p "$root/.review-bench"
  cp -R "$staging/." "$root/.review-bench/"
  echo "review-bench: copied the report into $root/.review-bench/"
fi
exit "$status"
