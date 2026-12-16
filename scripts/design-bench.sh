#!/usr/bin/env bash
# `pnpm design:bench` — the design bench (apps/api/scripts/design-bench.ts,
# _plans/design-review-rework/design-levels-adoption.md 0.3, _plans/post-deploy-bench.md 1.1).
#
#   pnpm design:bench -- --label <name> [--runs N] [--scenario <repo>/<name>] [--models <profile>]
#                        [--reference <run-id|label|sha>] [--env local|develop] [--suite design|planning]
#       real models at every design step — the operator's run. `--suite planning`
#       (_plans/design-review-rework/plan-review-on-the-shared-doer-reviewer-base.md 0.6) runs on
#       through Plan review and is judged only against `--reference <run-id>`; every flag but
#       `--env` is handed to the CLI unchanged. Through `scripts/cr-exec.sh`, as
#       `pnpm cr:test` runs, into the stack's api container:
#         local    (the default) the working tree's code: `pnpm test:replay`, then the worker
#                  restarted (cr-exec's --refresh-worker) — a workflow edit reaches the worker only
#                  on a restart after a green replay (AGENTS.md, "Workflow code edits"). The report
#                  records the working tree (`scripts/gate-inputs.sh`'s `tree <hash>`) and HEAD, and
#                  is copied into this clone's `.design-bench/<label>/<date>.{json,md}`.
#         develop  the deployed build (`rogo-core-develop-api-develop-1`, `-u node`): no replay and no
#                  worker restart — a deploy refreshes develop, not a restart. The report stays on
#                  develop, under its DATA_DIR.
#       Either way the report is stored at `$DATA_DIR/bench/<run-id>/report.{json,md}` on that
#       stack, and the CLI prints `ROGO-BENCH {…}` lines (run, report, verdict) a parent can read.
#       `ROGO_BENCH_RUN_ID` names the run id; else `bench-<UTC stamp>-<pid>`.
#   pnpm design:bench -- --compare <a> <b> [--across-models] [--suite planning]
#       on the host: reads `.design-bench/<a>/` and `<b>/`'s newest reports (a planning report's
#       under `.design-bench/planning/`), no stack needed, and applies the suite's budgets to <b>
#       with <a> as its reference.

set -euo pipefail

root="$(git rev-parse --show-toplevel)"
cd "$root"

env_name=local
args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --env) env_name="${2:-}"; shift; [ $# -gt 0 ] && shift ;;
    --env=*) env_name="${1#--env=}"; shift ;;
    --) shift ;;
    *) args+=("$1"); shift ;;
  esac
done

for arg in ${args[@]+"${args[@]}"}; do
  if [ "$arg" = "--compare" ]; then
    exec pnpm --filter @rogo/api exec tsx scripts/design-bench.ts "${args[@]}" --out "$root/.design-bench"
  fi
done

run_id="${ROGO_BENCH_RUN_ID:-bench-$(date -u +%Y%m%dT%H%M%S)-$$}"

case "$env_name" in
  local)
    data_dir="$(docker compose exec -T api printenv DATA_DIR | tr -d '\r')"
    [ -n "$data_dir" ] || { echo "design-bench: the local api container has no DATA_DIR — is the stack up?" >&2; exit 1; }

    pnpm test:replay
    inputs="$(scripts/gate-inputs.sh typecheck)"
    tree="${inputs%%$'\n'*}"
    tree="${tree#tree }"
    head="$(git rev-parse HEAD)"

    # The legacy copy is written to a staging folder under the stack's DATA_DIR (the same path on
    # the host and in the container) and copied into this clone's `.design-bench/`.
    staging="$data_dir/design-bench/out-$$"
    trap 'rm -rf "$staging"' EXIT

    status=0
    ROGO_CR_ENV=local scripts/cr-exec.sh --refresh-worker design-bench.ts ${args[@]+"${args[@]}"} \
      --stack local --run-id "$run_id" --sha "$head" --working-tree "$tree" --out "$staging" || status=$?

    if [ -d "$staging" ]; then
      mkdir -p "$root/.design-bench"
      cp -R "$staging/." "$root/.design-bench/"
      echo "design-bench: copied the report into $root/.design-bench/"
    fi
    echo "design-bench: run $run_id stored under $data_dir/bench/$run_id/"
    exit "$status"
    ;;
  develop)
    container="${ROGO_CR_CONTAINER:-rogo-core-develop-api-develop-1}"
    data_dir="$(docker exec "$container" printenv DATA_DIR 2>/dev/null | tr -d '\r' || true)"
    status=0
    ROGO_CR_ENV=develop scripts/cr-exec.sh design-bench.ts ${args[@]+"${args[@]}"} \
      --stack develop --run-id "$run_id" || status=$?
    echo "design-bench: run $run_id stored on develop under ${data_dir:-<its DATA_DIR>}/bench/$run_id/"
    exit "$status"
    ;;
  *)
    echo "design-bench: --env takes local or develop, not '$env_name'" >&2
    exit 2
    ;;
esac
