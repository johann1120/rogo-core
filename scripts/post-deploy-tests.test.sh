#!/usr/bin/env bash
# Tests for `scripts/post-deploy-tests.sh` (_plans/fake-only-build-gate.md, Phase 5): the real
# script, copied into a temp git checkout, with `pnpm` stubbed on PATH — the stub writes each
# suite's vitest JSON report and exits with the code the case asks for. Never runs a test suite.
#
#   scripts/post-deploy-tests.test.sh
#
# Cases: every suite (real, sim, box) green writes `green` with their counts and exits 0; a failed real spec writes
# `red` naming the failed file and exits 1, and sim still runs; a suite that writes no report is
# red; a Prisma generate that fails writes `red` with its error, runs no suite and exits 2; no
# `--out` refuses. Part of `pnpm test:deploy`. Exit 0 when every case passes.

set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/rogo-post-deploy-tests-test.XXXXXX")
trap 'rm -rf "$T"' EXIT
fails=0
pass() { printf 'ok   %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; [ -z "${2:-}" ] || printf '%s\n' "$2" | sed 's/^/     /'; fails=$((fails + 1)); }

repo="$T/repo"
mkdir -p "$repo/scripts" "$repo/bin"
cp "$here/post-deploy-tests.sh" "$repo/scripts/post-deploy-tests.sh"
# The box-script suite's stub: logs, writes its report unless STUB_NO_REPORT=box, exits STUB_BOX_EXIT.
cat > "$repo/scripts/test-deploy.sh" <<'STUB'
#!/usr/bin/env bash
printf 'test-deploy %s\n' "$*" >> "$PNPM_LOG"
code=${STUB_BOX_EXIT:-0}; status=passed; failed=0
[ "$code" -eq 0 ] || { status=failed; failed=1; }
if [ "${STUB_NO_REPORT:-}" != box ]; then
  printf '{"numTotalTests":3,"numFailedTests":%s,"testResults":[{"name":"%s/scripts/a.test.sh","status":"passed"},{"name":"%s/scripts/box.test.sh","status":"%s"}]}\n' \
    "$failed" "$REPO" "$REPO" "$status" > "$3"
fi
exit "$code"
STUB
chmod +x "$repo/scripts/test-deploy.sh"
git -C "$repo" init -q && git -C "$repo" -c user.email=t@t -c user.name=t commit -q --allow-empty -m t
# The stub: logs its arguments; for `test:real` / `test:sim` writes a report under ROGO_REPORT_DIR
# unless STUB_NO_REPORT names the suite, and exits with STUB_<SUITE>_EXIT; `db:generate` exits
# STUB_PRISMA_EXIT.
cat > "$repo/bin/pnpm" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$PNPM_LOG"
case "$*" in
  *db:generate*) exit "${STUB_PRISMA_EXIT:-0}" ;;
  *test:real*) suite=real; code=${STUB_REAL_EXIT:-0} ;;
  *test:sim*) suite=sim; code=${STUB_SIM_EXIT:-0} ;;
  *) exit 0 ;;
esac
if [ "${STUB_NO_REPORT:-}" != "$suite" ]; then
  status=passed; failed=0
  [ "$code" -eq 0 ] || { status=failed; failed=1; }
  printf '{"numTotalTests":3,"numFailedTests":%s,"testResults":[{"name":"%s/apps/api/test/a.spec.ts","status":"passed"},{"name":"%s/apps/api/test/%s.spec.ts","status":"%s"}]}\n' \
    "$failed" "$REPO" "$REPO" "$suite" "$status" > "$ROGO_REPORT_DIR/$suite.json"
fi
exit "$code"
STUB
chmod +x "$repo/bin/pnpm"

# run <env...>: runs the copied script with a fresh log and verdict; sets rc, out, verdict.
run() {
  : > "$T/pnpm.log"; rm -rf "$T/out"
  out=$(cd "$repo" && env PATH="$repo/bin:$PATH" PNPM_LOG="$T/pnpm.log" REPO="$repo" "$@" \
    scripts/post-deploy-tests.sh --out "$T/out/verdict.json" 2>&1)
  rc=$?
  verdict=$(cat "$T/out/verdict.json" 2>/dev/null || true)
}
field() { node -e 'const v=JSON.parse(process.argv[1]);console.log(eval("v."+process.argv[2]))' "$verdict" "$1"; }

run
if [ "$rc" -eq 0 ] && [ "$(field verdict)" = green ] && [ "$(field 'suites.map(s=>s.suite+":"+s.files+":"+s.tests).join(",")')" = 'real:2:3,sim:2:3,box:2:3' ] &&
  [ "$(grep -c 'test:' "$T/pnpm.log")" -eq 2 ]; then
  pass 'every suite green writes green with their counts and exits 0'
else
  fail 'every suite green writes green with their counts and exits 0' "rc=$rc"$'\n'"$verdict"$'\n'"$out"
fi

run STUB_REAL_EXIT=1
if [ "$rc" -eq 1 ] && [ "$(field verdict)" = red ] &&
  [ "$(field 'suites[0].failedFiles.join(",")')" = 'apps/api/test/real.spec.ts' ] &&
  grep -q 'test:sim' "$T/pnpm.log"; then
  pass 'a failed real spec writes red naming its file, exits 1, and sim still runs'
else
  fail 'a failed real spec writes red naming its file, exits 1, and sim still runs' "rc=$rc"$'\n'"$verdict"$'\n'"$out"
fi

run STUB_BOX_EXIT=1
if [ "$rc" -eq 1 ] && [ "$(field verdict)" = red ] && [ "$(field 'suites[2].failedFiles.join(",")')" = 'scripts/box.test.sh' ]; then
  pass 'a failed box-script suite writes red naming its file and exits 1'
else
  fail 'a failed box-script suite writes red naming its file and exits 1' "rc=$rc"$'\n'"$verdict"$'\n'"$out"
fi

run STUB_NO_REPORT=sim
if [ "$rc" -eq 1 ] && [ "$(field verdict)" = red ] && [ "$(field 'suites[1].report')" = null ]; then
  pass 'a suite that writes no report is red'
else
  fail 'a suite that writes no report is red' "rc=$rc"$'\n'"$verdict"$'\n'"$out"
fi

run STUB_PRISMA_EXIT=1
if [ "$rc" -eq 2 ] && [ "$(field verdict)" = red ] && [ "$(field error)" = 'the Prisma client did not generate' ] &&
  ! grep -q 'test' "$T/pnpm.log"; then
  pass 'a failed Prisma generate writes red with its error, runs no suite, exits 2'
else
  fail 'a failed Prisma generate writes red with its error, runs no suite, exits 2' "rc=$rc"$'\n'"$verdict"$'\n'"$out"
fi

out=$(cd "$repo" && scripts/post-deploy-tests.sh 2>&1); rc=$?
if [ "$rc" -eq 2 ] && printf '%s' "$out" | grep -qF -- '--out <verdict.json> is required'; then
  pass 'no --out refuses'
else
  fail 'no --out refuses' "rc=$rc"$'\n'"$out"
fi

if [ "$fails" -eq 0 ]; then echo 'post-deploy-tests.test: all cases passed'; exit 0; fi
echo "post-deploy-tests.test: $fails case(s) failed"
exit 1
