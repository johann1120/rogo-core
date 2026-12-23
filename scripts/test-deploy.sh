#!/usr/bin/env bash
# `pnpm test:deploy` — the box scripts' own tests, side by side, split by cost:
#
#   scripts/test-deploy.sh                                   the gate set (fast, portable suites;
#                                                            `pnpm check`)
#   scripts/test-deploy.sh --post-deploy [--report <json>]   the box set (the post-deploy `tests`
#                                                            suite, scripts/post-deploy-tests.sh)
#
# The gate set passes wherever `pnpm check` runs — a Mac, and the Linux worker a change request's
# developer runs in (node-slim: no python3, GNU coreutils). A suite goes in the box set when it is
# slow (past a minute on a loaded build box: deploy, release, setup-repo, janitor, prod copy) or
# needs the box itself (macOS `stat -f` and mount table: storage; python3: gate inventory). The box
# set runs after a develop deploy, alone on the build box (a Mac), where its timing cases are not
# raced by the gate's other stages.
#
# Each suite is hermetic (its own temp dir, docker / ssh / pnpm stubbed on PATH), so they run
# concurrently: the wall clock is the slowest one instead of their sum. Each suite's output goes to
# its own log; a red suite's log is printed whole at the end. `--report` also writes a summary in
# the vitest JSON shape the post-deploy verdict reads (numTotalTests, numFailedTests, testResults
# with one entry per suite). Exit 0 only when every suite passes. In `pnpm check` it is skipped
# unless its inputs (`inputs` of test:deploy in scripts/gate-stages.json) changed.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
cd "$here/.." || exit 2

gate_suites=(
  scripts/deploy-entry.test.sh
  scripts/e2e-stack.test.sh
  scripts/post-deploy-tests.test.sh
  scripts/design-bench.test.sh
  scripts/lint.test.sh
)
slow_suites=(
  scripts/deploy.test.sh
  scripts/rogo-release/rogo-release.test.sh
  scripts/setup-repo/setup-repo.test.sh
  scripts/box-janitor/test/run-tests.sh
  scripts/prod-copy/copy.test.sh
  scripts/storage/test/run-tests.sh   # macOS: BSD `stat -f`, the macOS mount table
  scripts/gate-inventory.test.sh      # python3
)

set_name=gate
report=""
while [ $# -gt 0 ]; do
  case "$1" in
    --post-deploy) set_name=post-deploy; shift ;;
    --report) report=${2:-}; shift 2 ;;
    *) echo "test-deploy: unknown argument: $1" >&2; exit 2 ;;
  esac
done
if [ "$set_name" = gate ]; then suites=("${gate_suites[@]}"); else suites=("${slow_suites[@]}"); fi

logs=$(mktemp -d "${TMPDIR:-/tmp}/test-deploy.XXXXXX")
trap 'rm -rf "$logs"' EXIT

pids=()
for i in "${!suites[@]}"; do
  s=${suites[$i]}
  ( start=$(date +%s); "$s" >"$logs/$i.log" 2>&1; rc=$?
    echo "$rc $(( $(date +%s) - start ))" >"$logs/$i.rc" ) &
  pids+=($!)
done
wait "${pids[@]}"

failed=0
for i in "${!suites[@]}"; do
  read -r rc secs <"$logs/$i.rc" || { rc=1; secs=?; }
  if [ "$rc" -eq 0 ]; then
    printf 'ok    %4ss  %s\n' "$secs" "${suites[$i]}"
  else
    printf 'FAIL  %4ss  %s (exit %s)\n' "$secs" "${suites[$i]}" "$rc"
    failed=$((failed + 1))
  fi
done
for i in "${!suites[@]}"; do
  read -r rc _ <"$logs/$i.rc" || rc=1
  [ "$rc" -eq 0 ] && continue
  printf '\n── %s ──\n' "${suites[$i]}"
  cat "$logs/$i.log"
done
if [ -n "$report" ]; then
  mkdir -p "$(dirname "$report")"
  {
    printf '{"numTotalTests":%s,"numFailedTests":%s,"testResults":[' "${#suites[@]}" "$failed"
    for i in "${!suites[@]}"; do
      read -r rc _ <"$logs/$i.rc" || rc=1
      status=passed; [ "$rc" -eq 0 ] || status=failed
      [ "$i" -eq 0 ] || printf ','
      printf '{"name":"%s","status":"%s"}' "$PWD/${suites[$i]}" "$status"
    done
    printf ']}\n'
  } >"$report"
fi
[ "$failed" -eq 0 ] && echo "test:deploy ($set_name): all ${#suites[@]} suites passed" && exit 0
echo "test:deploy ($set_name): $failed of ${#suites[@]} suites failed"
exit 1
