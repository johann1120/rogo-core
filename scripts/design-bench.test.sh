#!/usr/bin/env bash
# Tests for `scripts/design-bench.sh` (_plans/post-deploy-bench.md B.1, 1.1): the real wrapper and
# the real `scripts/cr-exec.sh`, copied into a temp checkout, with `git`, `docker` and `pnpm`
# stubbed on PATH to record each call — never Docker, never a stack, never a model.
#
#   scripts/design-bench.test.sh
#
# Cases: a local run replays the workflow histories BEFORE it restarts the worker, then runs the
# CLI in the local api container with its stack, run id, HEAD, working tree and staging folder, and
# copies the staged report into `.design-bench/`; `--suite` and `--reference` reach the CLI
# unchanged on that path (plan-review-on-the-shared-doer-reviewer-base 0.6); a develop run goes through `docker exec -u node`
# on the develop api container with no replay and no worker restart; the CLI's exit status is the
# wrapper's; `--compare` runs on the host with no stack, its `--suite` handed on; an unknown `--env` is refused (exit 2).
# Part of `pnpm test:deploy`. Exit 0 when every case passes.

set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/rogo-design-bench-test.XXXXXX")
trap 'rm -rf "$T"' EXIT
fails=0
pass() { printf 'ok   %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; [ -z "${2:-}" ] || printf '%s\n' "$2" | sed 's/^/     /'; fails=$((fails + 1)); }

repo="$T/repo"
data="$T/data"
mkdir -p "$repo/scripts" "$repo/bin" "$data"
cp "$here/design-bench.sh" "$repo/scripts/design-bench.sh"
cp "$here/cr-exec.sh" "$repo/scripts/cr-exec.sh"
cat > "$repo/scripts/gate-inputs.sh" <<'STUB'
#!/usr/bin/env bash
printf 'tree 7ree000000000000000000000000000000000000\ntypecheck k\n'
STUB
# Each call is one line: the command, then its arguments joined by the unit separator.
cat > "$repo/bin/git" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  "rev-parse --show-toplevel") echo "$FAKE_ROOT" ;;
  "rev-parse HEAD") echo "headfeed00000000000000000000000000000000" ;;
  *) exit 1 ;;
esac
STUB
cat > "$repo/bin/pnpm" <<'STUB'
#!/usr/bin/env bash
(IFS=$'\037'; printf 'pnpm\037%s\n' "$*") >> "$CALLS"
STUB
cat > "$repo/bin/docker" <<'STUB'
#!/usr/bin/env bash
(IFS=$'\037'; printf 'docker\037%s\n' "$*") >> "$CALLS"
case "$*" in
  *"printenv DATA_DIR"*) echo "$FAKE_DATA"; exit 0 ;;
  "inspect -f {{.State.Running}} "*) echo true; exit 0 ;;
esac
# The CLI's run: stage a report where `--out` points, then exit as told.
if printf '%s\n' "$@" | grep -qx 'scripts/design-bench.ts'; then
  out=''; prev=''
  for a in "$@"; do [ "$prev" = --out ] && out=$a; prev=$a; done
  if [ -n "$out" ]; then mkdir -p "$out/x"; echo '{}' > "$out/x/2026-11-08.json"; fi
  exit "${FAKE_EXIT:-0}"
fi
exit 0
STUB
chmod +x "$repo/scripts/"*.sh "$repo/bin/"*

# run <args...>: the copied wrapper, a fresh call log.
run() {
  : > "$T/calls.log"
  out=$(env -u ROGO_CR_ENV -u ROGO_CR_CONTAINER PATH="$repo/bin:$PATH" CALLS="$T/calls.log" \
    FAKE_ROOT="$repo" FAKE_DATA="$data" ROGO_BENCH_RUN_ID=bench-t "$repo/scripts/design-bench.sh" "$@" 2>&1)
  rc=$?
  calls=$(tr '\037' ' ' < "$T/calls.log")
}
line_of() { printf '%s\n' "$calls" | grep -n -- "$1" | head -1 | cut -d: -f1; }

run -- --label x --runs 1
replay=$(line_of '^pnpm test:replay$')
restart=$(line_of '^docker compose restart worker$')
cli=$(line_of 'scripts/design-bench.ts')
want="docker compose exec -T -e NODE_OPTIONS= -e ROGO_API_URL=http://127.0.0.1:4500/api api pnpm --filter @rogo/api exec tsx scripts/design-bench.ts --label x --runs 1 --stack local --run-id bench-t --sha headfeed00000000000000000000000000000000 --working-tree 7ree000000000000000000000000000000000000 --out $data/design-bench/out-"
if [ "$rc" -eq 0 ] && [ -n "$replay" ] && [ -n "$restart" ] && [ "$replay" -lt "$restart" ] && [ "$restart" -lt "$cli" ] &&
  printf '%s\n' "$calls" | grep -qF -- "$want" &&
  [ -f "$repo/.design-bench/x/2026-11-08.json" ] &&
  printf '%s\n' "$out" | grep -qF "run bench-t stored under $data/bench/bench-t/"; then
  pass 'local: replay before the worker restart, then the CLI with its identity; the report copied'
else
  fail 'local: replay before the worker restart, then the CLI with its identity; the report copied' "rc=$rc"$'\n'"$calls"$'\n'"$out"
fi

run -- --suite planning --label before --reference bench-0
want="docker compose exec -T -e NODE_OPTIONS= -e ROGO_API_URL=http://127.0.0.1:4500/api api pnpm --filter @rogo/api exec tsx scripts/design-bench.ts --suite planning --label before --reference bench-0 --stack local --run-id bench-t "
if [ "$rc" -eq 0 ] && printf '%s\n' "$calls" | grep -qF -- "$want" && [ -n "$(line_of '^pnpm test:replay$')" ]; then
  pass '--suite and --reference reach the CLI unchanged, on the same local path'
else
  fail '--suite and --reference reach the CLI unchanged, on the same local path' "rc=$rc"$'\n'"$calls"$'\n'"$out"
fi

run --label x --env develop
if [ "$rc" -eq 0 ] && ! printf '%s\n' "$calls" | grep -q 'test:replay' && ! printf '%s\n' "$calls" | grep -q 'restart' &&
  printf '%s\n' "$calls" | grep -qxF 'docker exec -i -u node -e NODE_OPTIONS= -e ROGO_API_URL=http://127.0.0.1:4500/api rogo-core-develop-api-develop-1 pnpm --filter @rogo/api exec tsx scripts/design-bench.ts --label x --stack develop --run-id bench-t' &&
  printf '%s\n' "$out" | grep -qF "stored on develop under $data/bench/bench-t/"; then
  pass 'develop: docker exec -u node on the develop api, no replay, no worker restart'
else
  fail 'develop: docker exec -u node on the develop api, no replay, no worker restart' "rc=$rc"$'\n'"$calls"$'\n'"$out"
fi

FAKE_EXIT=1 run --label x
rc_local=$rc
FAKE_EXIT=3 run --label x --env=develop
if [ "$rc_local" -eq 1 ] && [ "$rc" -eq 3 ]; then
  pass "the CLI's exit status is the wrapper's"
else
  fail "the CLI's exit status is the wrapper's" "local rc=$rc_local develop rc=$rc"
fi

run -- --compare a b
if [ "$rc" -eq 0 ] && [ "$calls" = "pnpm --filter @rogo/api exec tsx scripts/design-bench.ts --compare a b --out $repo/.design-bench" ]; then
  pass '--compare: on the host, no stack'
else
  fail '--compare: on the host, no stack' "rc=$rc"$'\n'"$calls"
fi

run -- --suite planning --compare before after
if [ "$rc" -eq 0 ] && [ "$calls" = "pnpm --filter @rogo/api exec tsx scripts/design-bench.ts --suite planning --compare before after --out $repo/.design-bench" ]; then
  pass '--compare --suite planning: on the host, the suite handed on'
else
  fail '--compare --suite planning: on the host, the suite handed on' "rc=$rc"$'\n'"$calls"
fi

run --label x --env prod
if [ "$rc" -eq 2 ] && [ -z "$calls" ] && printf '%s\n' "$out" | grep -qF -- "--env takes local or develop, not 'prod'"; then
  pass 'an unknown --env is refused before anything runs'
else
  fail 'an unknown --env is refused before anything runs' "rc=$rc"$'\n'"$calls"$'\n'"$out"
fi

[ "$fails" -eq 0 ] || { echo "design-bench.test: $fails case(s) failed"; exit 1; }
echo "design-bench.test: all cases passed"
