#!/usr/bin/env bash
# The post-deploy `tests` suite (_plans/fake-only-build-gate.md, Phase 5): the api specs whose
# subject is a real process (`test:real`, test/_helpers/real-process-specs.ts), the sim suite
# (`test:sim`) and the slow box-script suites (`scripts/test-deploy.sh --post-deploy`), none in
# `pnpm check`, run on a checkout of a deployed SHA. rogo-admin runs it on
# the build box after every passed develop deploy (its `rogo/post-deploy-tests.sh` takes the lock,
# adds the worktree and installs it), and promotion reads the verdict.
#
#   scripts/post-deploy-tests.sh --out <verdict.json> [--reports <dir>]
#
# Run from the checkout's root with its node_modules installed. Generates the Prisma client and
# builds the two packages the api imports (as `pnpm check` does), then runs the suites one after
# the other — never side by side, and never beside a build, whose contention is why they left the
# gate. Each suite writes its vitest JSON report into the reports dir (default: beside the
# verdict). The verdict, one JSON object:
#
#   { "verdict": "green" | "red", "sha": "<HEAD>", "startedAt": "<iso>", "finishedAt": "<iso>",
#     "suites": [ { "suite": "real" | "sim" | "box", "exit": <n>, "files": <n>, "tests": <n>,
#                   "failed": <n>, "failedFiles": ["apps/api/…"], "report": "<path>" } ] }
#
# green only when every suite exits 0 and wrote their report; a missing report is red.
# Exit: 0 green, 1 red, 2 a usage error or a preparation step that failed (verdict `red`, no suite
# run, `error` says which).
set -uo pipefail

out=""
reports=""
while [ $# -gt 0 ]; do
  case "$1" in
    --out) out=${2:-}; shift 2 ;;
    --reports) reports=${2:-}; shift 2 ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "post-deploy-tests: unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$out" ] || { echo "post-deploy-tests: --out <verdict.json> is required" >&2; exit 2; }

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)
cd "$root" || exit 2
mkdir -p "$(dirname "$out")" || exit 2
out=$(cd "$(dirname "$out")" && pwd)/$(basename "$out")
[ -n "$reports" ] || reports=$(dirname "$out")/reports
mkdir -p "$reports" || exit 2
reports=$(cd "$reports" && pwd)

started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
sha=$(git rev-parse HEAD 2>/dev/null || echo unknown)

# One verdict writer: reads each suite's vitest JSON report and the exit codes given as
# `<suite>=<exit>` arguments.
write_verdict() {
  local error=$1; shift
  node - "$out" "$reports" "$sha" "$started" "$error" "$root" "$@" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const [out, reports, sha, startedAt, error, root, ...suites] = process.argv.slice(2);
const rows = suites.map((entry) => {
  const [suite, exitText] = entry.split('=');
  const exit = Number(exitText);
  const report = path.join(reports, `${suite}.json`);
  const row = { suite, exit, files: 0, tests: 0, failed: 0, failedFiles: [], report };
  try {
    const json = JSON.parse(fs.readFileSync(report, 'utf8'));
    const results = Array.isArray(json.testResults) ? json.testResults : [];
    row.files = results.length;
    row.tests = Number(json.numTotalTests) || 0;
    row.failed = Number(json.numFailedTests) || 0;
    row.failedFiles = results
      .filter((file) => file.status === 'failed')
      .map((file) => path.relative(root, file.name));
  } catch {
    row.report = null;
  }
  return row;
});
const green = error === '' && rows.length > 0 && rows.every((row) => row.exit === 0 && row.report !== null);
const verdict = {
  verdict: green ? 'green' : 'red',
  sha,
  startedAt,
  finishedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  suites: rows,
  ...(error === '' ? {} : { error }),
};
fs.writeFileSync(out, `${JSON.stringify(verdict, null, 2)}\n`);
console.log(`post-deploy-tests: ${verdict.verdict} (${out})`);
NODE
}

echo "post-deploy-tests — generating the Prisma client and building @rogo/api-schemas, @rogo/audit-events and @rogo/site-api"
if ! pnpm --filter @rogo/api db:generate > "$reports/prisma.log" 2>&1; then
  tail -20 "$reports/prisma.log"
  write_verdict 'the Prisma client did not generate'
  exit 2
fi
if ! pnpm --filter @rogo/api-schemas --filter @rogo/audit-events --filter @rogo/site-api build > "$reports/packages.log" 2>&1; then
  tail -20 "$reports/packages.log"
  write_verdict 'the packages did not build'
  exit 2
fi

echo "post-deploy-tests — test:real"
ROGO_REPORT_DIR=$reports pnpm --filter @rogo/api test:real
real_exit=$?
echo "post-deploy-tests — test:sim"
ROGO_REPORT_DIR=$reports pnpm --filter @rogo/api test:sim
sim_exit=$?
echo "post-deploy-tests — box scripts (test-deploy.sh --post-deploy)"
scripts/test-deploy.sh --post-deploy --report "$reports/box.json"
box_exit=$?

write_verdict '' "real=$real_exit" "sim=$sim_exit" "box=$box_exit"
grep -q '"verdict": "green"' "$out" && exit 0
exit 1
