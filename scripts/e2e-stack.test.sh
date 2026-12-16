#!/usr/bin/env bash
# Tests for `scripts/e2e-stack.sh test`'s spec manifest (ROGO_E2E_SPECS_FILE,
# _plans/developer-loop-speed-and-judge-convergence.md 5.5) and its one stack
# (_plans/e2e-to-integration-tests.md, Phase 6): the real script, copied into a temp checkout of
# fake spec files, with `pnpm` stubbed on PATH to record each call — never Docker, never a real
# stack.
#
#   scripts/e2e-stack.test.sh
#
# Cases: no manifest and an empty one run exactly the two kept-set commands, with `test` and
# `test --smoke` alike; `--shards 1` changes nothing and any other count refuses; a manifest's
# api e2e spec and web e2e spec (both outside the kept set) are handed to their runners, the web
# one as an escaped path after the kept five; a manifest's integration and sim specs run on their
# own runners before the stack's, outside the stack's env; a web unit spec runs on the web
# package's vitest; a manifest file missing from the tree, one no runner selects, and a path that
# is not repository-relative each refuse before any test runs. Part of `pnpm test:deploy`. Exit 0
# when every case passes.

set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/rogo-e2e-stack-test.XXXXXX")
trap 'rm -rf "$T"' EXIT
fails=0
pass() { printf 'ok   %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; [ -z "${2:-}" ] || printf '%s\n' "$2" | sed 's/^/     /'; fails=$((fails + 1)); }

repo="$T/repo"
mkdir -p "$repo/scripts" "$repo/apps/api/test/e2e/dispatch" "$repo/apps/api/src" \
  "$repo/apps/api/test/integration" "$repo/apps/api/test/sim" "$repo/apps/web/src/shared" \
  "$repo/apps/web/test/e2e/work-tracking" "$repo/bin"
cp "$here/e2e-stack.sh" "$repo/scripts/e2e-stack.sh"
for f in apps/api/test/e2e/lifecycle.e2e.spec.ts apps/api/test/e2e/dispatch/outside-smoke.e2e.spec.ts \
  apps/api/src/not-an-e2e.spec.ts apps/api/test/integration/store.int.spec.ts \
  apps/api/test/integration/_setup.ts apps/api/test/sim/redo-gate.sim.spec.ts \
  apps/web/src/shared/Pill.spec.tsx apps/web/test/e2e/work-tracking/intake-epic.flow.spec.ts \
  apps/web/test/e2e/landing.spec.ts; do
  : > "$repo/$f"
done
# Each call is one line: its arguments joined by the unit separator, then whether the stack's env
# was set when it ran (`stack=<api url>`).
cat > "$repo/bin/pnpm" <<'STUB'
#!/usr/bin/env bash
(IFS=$'\037'; printf '%s\n' "$*") >> "$PNPM_LOG"
printf '%s\n' "${E2E_API_URL:-none}" >> "$PNPM_LOG.env"
STUB
chmod +x "$repo/bin/pnpm"

# run <manifest-content|-> <args...>: runs the copied script, fresh pnpm log.
run() {
  local manifest=$1; shift
  : > "$T/pnpm.log"; : > "$T/pnpm.log.env"
  local env=(PATH="$repo/bin:$PATH" PNPM_LOG="$T/pnpm.log")
  if [ "$manifest" != - ]; then
    printf '%s' "$manifest" > "$T/specs.txt"
    env+=(ROGO_E2E_SPECS_FILE="$T/specs.txt")
  fi
  out=$(env -u ROGO_E2E_PROJECT -u ROGO_E2E_PORT_BASE -u ROGO_E2E_STATE_DIR -u ROGO_E2E_MANAGED \
    -u ROGO_E2E_SPECS_FILE -u ROGO_REPORT_DIR -u E2E_API_URL "${env[@]}" \
    "$repo/scripts/e2e-stack.sh" "$@" 2>&1)
  rc=$?
  calls=$(tr '\037' ' ' < "$T/pnpm.log")
  stacks=$(cat "$T/pnpm.log.env")
}

KEPT='--filter @rogo/api test:e2e:smoke
--filter @rogo/web e2e:smoke'

run - test --smoke
[ "$rc" -eq 0 ] && [ "$calls" = "$KEPT" ] && pass 'no manifest runs exactly the kept set' ||
  fail 'no manifest runs exactly the kept set' "rc=$rc"$'\n'"$calls"$'\n'"$out"

run - test
[ "$rc" -eq 0 ] && [ "$calls" = "$KEPT" ] && pass 'test without --smoke runs the same kept set' ||
  fail 'test without --smoke runs the same kept set' "rc=$rc"$'\n'"$calls"$'\n'"$out"

run - --shards 1 test --smoke
[ "$rc" -eq 0 ] && [ "$calls" = "$KEPT" ] && [ "$stacks" = $'http://localhost:19401\nhttp://localhost:19401' ] &&
  pass '--shards 1 is accepted and runs the one stack on its fixed ports' ||
  fail '--shards 1 is accepted and runs the one stack on its fixed ports' "rc=$rc"$'\n'"$calls"$'\n'"$stacks"$'\n'"$out"

run - --shards 3 test
[ "$rc" -eq 2 ] && [ -z "$calls" ] && printf '%s' "$out" | grep -qF 'only --shards 1 is accepted' &&
  pass 'any other shard count refuses before any run' ||
  fail 'any other shard count refuses before any run' "rc=$rc"$'\n'"$calls"$'\n'"$out"

run - env 2
[ "$rc" -eq 2 ] && printf '%s' "$out" | grep -qF 'the e2e stack is stack 1' &&
  pass 'env names stack 1 only' || fail 'env names stack 1 only' "rc=$rc"$'\n'"$out"

run - env 1
if [ "$rc" -eq 0 ] && grep -qx 'export ROGO_E2E_PROJECT=rogo-core-e2e-1' <<<"$out" &&
  grep -qx 'export E2E_BASE_URL=http://localhost:19400' <<<"$out" &&
  ! grep -qE 'LOKI|TEMPO_' <<<"$out" &&
  ! grep -qE 'LOKI|TEMPO_|GRAFANA|PROMETHEUS|OTLP|TEMPORAL_UI' "$repo/.check-all/e2e/1.env"; then
  pass 'env prints rogo-core-e2e-1 and no observability service'
else
  fail 'env prints rogo-core-e2e-1 and no observability service' "rc=$rc"$'\n'"$out"
fi

run '' test --smoke
[ "$rc" -eq 0 ] && [ "$calls" = "$KEPT" ] && pass 'an empty manifest runs exactly the kept set' ||
  fail 'an empty manifest runs exactly the kept set' "rc=$rc"$'\n'"$calls"$'\n'"$out"

run $'apps/api/test/e2e/dispatch/outside-smoke.e2e.spec.ts\n\napps/web/test/e2e/work-tracking/intake-epic.flow.spec.ts\n' test --smoke
if [ "$rc" -eq 0 ] &&
  [ "$calls" = $'--filter @rogo/api test:e2e:smoke test/e2e/dispatch/outside-smoke.e2e.spec.ts\n--filter @rogo/web e2e:smoke work-tracking/intake-epic\\.flow\\.spec\\.ts' ] &&
  printf '%s\n' "$out" | grep -qF 'manifest selects api apps/api/test/e2e/dispatch/outside-smoke.e2e.spec.ts' &&
  printf '%s\n' "$out" | grep -qF 'manifest selects web apps/web/test/e2e/work-tracking/intake-epic.flow.spec.ts'; then
  pass 'a manifest api e2e and web e2e spec outside the kept set go to their runs'
else
  fail 'a manifest api e2e and web e2e spec outside the kept set go to their runs' "rc=$rc"$'\n'"$calls"$'\n'"$out"
fi

run $'apps/api/test/sim/redo-gate.sim.spec.ts\napps/api/test/integration/store.int.spec.ts\n' test --smoke
expected=$'--filter @rogo/api test:specs test/integration/store.int.spec.ts
--filter @rogo/api test:sim test/sim/redo-gate.sim.spec.ts
'"$KEPT"
if [ "$rc" -eq 0 ] && [ "$calls" = "$expected" ] &&
  [ "$stacks" = $'none\nnone\nhttp://localhost:19401\nhttp://localhost:19401' ] &&
  printf '%s\n' "$out" | grep -qF 'manifest selects api-integration apps/api/test/integration/store.int.spec.ts' &&
  printf '%s\n' "$out" | grep -qF 'manifest selects api-sim apps/api/test/sim/redo-gate.sim.spec.ts'; then
  pass 'a manifest sim and int spec run on their own runners, without the stack, before the kept set'
else
  fail 'a manifest sim and int spec run on their own runners, without the stack, before the kept set' \
    "rc=$rc"$'\n'"$calls"$'\n'"$stacks"$'\n'"$out"
fi

run $'apps/web/src/shared/Pill.spec.tsx\n' test --smoke
[ "$rc" -eq 0 ] && [ "$calls" = $'--filter @rogo/web test src/shared/Pill.spec.tsx\n'"$KEPT" ] &&
  printf '%s\n' "$out" | grep -qF 'manifest selects web-unit apps/web/src/shared/Pill.spec.tsx' &&
  pass 'a manifest web unit spec runs on the web package vitest' ||
  fail 'a manifest web unit spec runs on the web package vitest' "rc=$rc"$'\n'"$calls"$'\n'"$out"

run $'apps/api/test/e2e/gone.e2e.spec.ts\n' test --smoke
[ "$rc" -eq 2 ] && [ -z "$calls" ] && printf '%s' "$out" | grep -qF 'spec manifest file is not in the tree: apps/api/test/e2e/gone.e2e.spec.ts' &&
  pass 'a manifest file missing from the tree refuses before any run' ||
  fail 'a manifest file missing from the tree refuses before any run' "rc=$rc"$'\n'"$calls"$'\n'"$out"

for f in apps/api/src/not-an-e2e.spec.ts apps/api/test/integration/_setup.ts; do
  run "$f"$'\n' test --smoke
  [ "$rc" -eq 2 ] && [ -z "$calls" ] && printf '%s' "$out" | grep -qF 'not selected by any runner' &&
    pass "a manifest file no runner selects refuses before any run ($f)" ||
    fail "a manifest file no runner selects refuses before any run ($f)" "rc=$rc"$'\n'"$calls"$'\n'"$out"
done

run $'../outside.e2e.spec.ts\n' test --smoke
[ "$rc" -eq 2 ] && [ -z "$calls" ] && printf '%s' "$out" | grep -qF 'not a repository-relative path' &&
  pass 'a manifest path outside the tree refuses' ||
  fail 'a manifest path outside the tree refuses' "rc=$rc"$'\n'"$calls"$'\n'"$out"

run $'apps/web/test/e2e/landing.spec.ts\napps/api/test/sim/redo-gate.sim.spec.ts\n' specs
[ "$rc" -eq 0 ] && [ -z "$calls" ] &&
  [ "$out" = $'e2e-stack: manifest selects web apps/web/test/e2e/landing.spec.ts\ne2e-stack: manifest selects api-sim apps/api/test/sim/redo-gate.sim.spec.ts' ] &&
  pass 'specs validates and prints the selection without running anything' ||
  fail 'specs validates and prints the selection without running anything' "rc=$rc"$'\n'"$calls"$'\n'"$out"

run $'apps/api/src/not-an-e2e.spec.ts\n' specs
[ "$rc" -eq 2 ] && pass 'specs refuses what test would refuse' ||
  fail 'specs refuses what test would refuse' "rc=$rc"$'\n'"$out"

cat > "$repo/bin/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$PNPM_LOG"
STUB
chmod +x "$repo/bin/docker"
run - down
[ "$rc" -eq 0 ] && [ "$calls" = "compose -p rogo-core-e2e-1 --env-file $(cd "$repo" && pwd -P)/.check-all/e2e/1.env -f docker-compose.yml -f docker-compose.e2e.yml --profile e2e-off down -v" ] &&
  pass 'teardown addresses only the Core test project' ||
  fail 'teardown addresses only the Core test project' "$calls"

[ "$fails" -eq 0 ] || { printf '%s case(s) failed\n' "$fails"; exit 1; }
printf 'e2e-stack.test: all cases passed\n'
