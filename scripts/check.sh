#!/usr/bin/env bash
# `pnpm check`: the gate at the end of a plan, its stages side by side — everything a change
# request runs on this repo (its base check's and developer's lint, typecheck and test, and
# local_verification's browser-smoke, which is e2e:smoke), so an issue is found before new work goes
# to one. `pnpm check:quick` (`--quick`): only the stages marked `quick` in scripts/gate-stages.json
# — typecheck, lint and the unit suites — the gate between phases.
#
# A stage marked `docker` (e2e:smoke) needs Docker: where `docker info` does not answer (a change
# request's Linux worker, whose local_verification runs it instead) or ROGO_GATE_NO_E2E=1 (the
# deploy recipe), it is left out, and the run says so.
#
# The Prisma client is generated and the two packages every other stage imports are built
# once; then every stage in scripts/gate-stages.json runs as its own background job with its own
# log, `.check-all/check/<stage>.log`. No stop on the first red: each stage prints its verdict as
# it finishes, the summary at the end names the red ones with their first error, and
# `.check-all/check/summary.json` keeps stage, result, seconds, skipped and the inputs key for whoever reads it
# next (scripts/check-all.sh, the build box). The summary lines carry no `stage:` prefix — the
# admin's build parser owns `^stage: `.
#
#   scripts/check.sh               # every stage; one that already passed on these inputs is skipped
#   scripts/check.sh --no-skip     # every stage runs (also ROGO_GATE_NO_SKIP=1)
#   scripts/check.sh --coverage    # coverage:api / coverage:web in place of test:api / test:web
#   scripts/check.sh --only lint,test:web
#   scripts/check.sh --quick       # the stages marked `quick` only (pnpm check:quick)
#
# Each stage's command runs without its `pre*` hook (the packages are already built). `build`
# waits for `typecheck` and `lint`: `next build` empties `.next/`, which web tsc and eslint read.
#
# Skip: a stage that passes is recorded under its inputs key (scripts/gate-inputs.sh: the working
# tree's content, Node, OS/arch), `.check-all/results/<stage>/<key>.json`, the newest 20 per
# stage; the next run on the same key prints `skipped:` and does not run it. Only a pass is
# recorded, and only when the key after the stage is the one before it (no edit landed mid-run).
# check:all, the build box and the deploy recipe pass --no-skip / ROGO_GATE_NO_SKIP=1, so reuse
# reaches a local `pnpm check` only. _plans/faster-check-gates.md, Phases 2 and 5.
#
# With ROGO_ADMIN_URL set, a stage's key is looked up in the admin first (`GET
# /gate-passes/<key>`, ROGO_ADMIN_TOKEN as its bearer when set): a pass the build box recorded for
# the same inputs skips it too. The admin writes those passes from its own builds only; this
# script never posts one. An admin that does not answer is said once, and the local record is
# used. _plans/faster-check-gates.md, Phase 8.
#
# That lookup is a DEV MACHINE's: ROGO_ADMIN_URL comes from the developer's own shell only —
# this script reads no `.env`, and no instance's `.env` carries the key (an instance never calls
# the admin, _plans/deploy-instances.md, "Security boundary"). A deploy's gate never makes it:
# `_rogo/deploy.sh` runs this script with ROGO_ADMIN_URL and ROGO_ADMIN_TOKEN unset, and with
# ROGO_GATE_NO_SKIP=1, under which no stage is looked up at all.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)
cd "$root" || exit 2

coverage=0
only=""
quick=0
no_skip=0
[ "${ROGO_GATE_NO_SKIP:-}" = "1" ] && no_skip=1
while [ $# -gt 0 ]; do
  case "$1" in
    --coverage) coverage=1; shift ;;
    --no-skip) no_skip=1; shift ;;
    --only) only=$2; shift 2 ;;
    --quick) quick=1; shift ;;
    --) shift ;;
    -h|--help) sed -n '2,34p' "$0"; exit 0 ;;
    *) echo "check: unknown argument: $1" >&2; exit 2 ;;
  esac
done

# shellcheck source=scripts/gate-reports.sh
source "$here/gate-reports.sh"
gate_reports_open

out=.check-all/check
results=.check-all/results
keep=20
rm -rf "$out"
mkdir -p "$out" "$results"

# The test workers each vitest stage may start (apps/api/vitest.config.ts and
# apps/web/vitest.config.ts read it): 12, or the cores less two. The api suite gains nothing past
# 12 (_plans/faster-check-gates.md 4.5), it is the stage the gate waits on, and the other stages are
# short beside it (lint warm, typecheck, the web suite).
if [ -z "${ROGO_TEST_WORKERS:-}" ]; then
  cores=$(node -p 'require("node:os").availableParallelism()')
  ROGO_TEST_WORKERS=$(( cores - 2 < 12 ? cores - 2 : 12 ))
  [ "$ROGO_TEST_WORKERS" -lt 2 ] && ROGO_TEST_WORKERS=2
fi
export ROGO_TEST_WORKERS

# The stage list: name, the stages it waits for, its report (or -), its command — one
# tab-separated line each.
# Docker answers, and the run may use it (the deploy recipe says ROGO_GATE_NO_E2E=1).
docker=0
[ "${ROGO_GATE_NO_E2E:-}" != 1 ] && docker info > /dev/null 2>&1 && docker=1
plan=$(node - "$here/gate-stages.json" "$coverage" "$only" "$quick" "$docker" <<'JS'
const [path, coverage, only, quick, docker] = process.argv.slice(2);
const spec = JSON.parse(require('node:fs').readFileSync(path, 'utf8'));
let wanted = only ? new Set(only.split(',')) : null;
if (quick === '1') {
  const q = Object.entries(spec.stages).filter(([, s]) => s.quick).map(([n]) => n);
  wanted = new Set(wanted === null ? q : q.filter((n) => wanted.has(n)));
}
// Under --coverage a stage runs as its variant, so a stage waiting on it waits on the variant's name.
const as = (name) => (coverage === '1' && spec.stages[name]?.coverage) || name;
for (let [name, stage] of Object.entries(spec.stages)) {
  if (coverage === '1' && stage.coverage)
    [name, stage] = [stage.coverage, { ...stage, ...spec.variants[stage.coverage] }];
  if (wanted !== null && !wanted.has(name)) continue;
  if (stage.docker && docker !== '1') {
    console.error(`check — ${name} not run: no Docker here (or ROGO_GATE_NO_E2E=1)`);
    continue;
  }
  const after = (stage.after ?? []).map(as).filter((a) => wanted === null || wanted.has(a)).join(',');
  console.log(`${name}\t${after || '-'}\t${stage.report || '-'}\t${stage.run}`);
}
JS
) || exit 2
[ -n "$plan" ] || { echo "check: no stage matches --only $only" >&2; exit 2; }
names=$(echo "$plan" | cut -f1)

# Each stage's inputs key before anything runs, `<stage> <key>` per line.
# shellcheck disable=SC2086 # one word per stage name
keys_before=$("$here/gate-inputs.sh" $names) || exit 2
key_of() { echo "$1" | awk -v s="$2" '$1 == s { print $2 }'; }
tree=$(key_of "$keys_before" tree)

# The build box's pass for a key, as `<at> <sha>`: 1 when it has none, 2 when the admin did not
# answer.
admin=${ROGO_ADMIN_URL:-}
admin_pass() {
  local reply code auth=()
  [ -n "${ROGO_ADMIN_TOKEN:-}" ] && auth=(-H "Authorization: Bearer $ROGO_ADMIN_TOKEN")
  reply=$(curl -sS --max-time 3 -w '\n%{http_code}' "${auth[@]+"${auth[@]}"}" \
    "${admin%/}/gate-passes/$1" 2>/dev/null) || return 2
  code=${reply##*$'\n'}
  [ "$code" = 404 ] && return 1
  [ "$code" = 200 ] || return 2
  node -e 'const reply = JSON.parse(process.argv[1]); const pass = reply.data ?? reply;
console.log(pass.at, pass.sha.slice(0, 12))' "${reply%$'\n'*}" 2>/dev/null || return 2
}

trap 'trap - INT TERM; echo; echo "check: interrupted"; kill 0' INT TERM

started=$(date +%s)
echo "check — generating the Prisma client and building @rogo/api-schemas, @rogo/audit-events and @rogo/site-api"
if ! pnpm --filter @rogo/api db:generate > "$out/prisma.log" 2>&1; then
  tail -20 "$out/prisma.log"
  echo "check — FAILED: the Prisma client did not generate ($out/prisma.log)"
  exit 1
fi
if ! pnpm --filter @rogo/api-schemas --filter @rogo/audit-events --filter @rogo/site-api build > "$out/packages.log" 2>&1; then
  tail -20 "$out/packages.log"
  echo "check — FAILED: the packages did not build ($out/packages.log)"
  exit 1
fi
# The web suite's browser project runs in Playwright's headless Chromium. Installed here when it is
# missing, so the gate needs nothing set up beforehand — on a Mac and in a change request's Linux
# worker alike; a no-op (well under a second) once it is there. PLAYWRIGHT_BROWSERS_PATH, when set,
# is where it goes.
if echo "$names" | grep -qE '^(test|coverage):web$'; then
  if ! pnpm --filter @rogo/web exec playwright install chromium --only-shell > "$out/browser.log" 2>&1; then
    tail -20 "$out/browser.log"
    echo "check — FAILED: Playwright's Chromium did not install ($out/browser.log)"
    exit 1
  fi
fi

run_stage() {
  local name=$1 after=$2 command=$3 dep t0 result
  if [ "$after" != "-" ]; then
    for dep in ${after//,/ }; do
      while [ ! -f "$out/$dep.result" ]; do sleep 1; done
    done
  fi
  t0=$(date +%s)
  if bash -c "$command" > "$out/$name.log" 2>&1; then result=pass; else result=fail; fi
  echo "$result $(( $(date +%s) - t0 )) run" > "$out/$name.result"
  printf '  %-4s  %-18s %4ss\n' "$result" "$name" "$(( $(date +%s) - t0 ))"
}

# A stage with a recorded pass on its key is not run: its result file says so, and a stage
# waiting on it goes ahead at once.
skip_stage() {
  local name=$1 record=$2 at
  at=$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).at)' "$record")
  echo "pass 0 skipped" > "$out/$name.result"
  printf '  %-4s  %-18s skipped: passed at %s on %s\n' pass "$name" "$at" "$(basename "$record" .json)"
}

echo "check — $(echo "$plan" | wc -l | tr -d ' ') stages, $ROGO_TEST_WORKERS test workers each; logs in $out/"
while IFS=$'\t' read -r name after _report command; do
  key=$(key_of "$keys_before" "$name")
  record="$results/$name/$key.json"
  if [ "$no_skip" -eq 0 ] && [ -n "$admin" ]; then
    if built=$(admin_pass "$key"); then
      echo "pass 0 skipped" > "$out/$name.result"
      printf '  %-4s  %-18s skipped: the build box passed it at %s (%s) on %s\n' pass "$name" \
        "${built% *}" "${built#* }" "$key"
      continue
    elif [ $? -eq 2 ]; then
      echo "  check: the admin at $admin did not answer — local passes only"
      admin=""
    fi
  fi
  if [ "$no_skip" -eq 0 ] && [ -f "$record" ]; then
    skip_stage "$name" "$record"
  else
    run_stage "$name" "$after" "$command" &
  fi
done <<< "$plan"
wait

# Record each pass whose inputs did not change while it ran; keep the newest $keep per stage.
# shellcheck disable=SC2086 # one word per stage name
keys_after=$("$here/gate-inputs.sh" $names) || keys_after=""
while IFS=$'\t' read -r name _after report _command; do
  read -r result seconds how < "$out/$name.result" || continue
  key=$(key_of "$keys_before" "$name")
  [ "$result" = pass ] && [ "$how" = run ] && [ "$key" = "$(key_of "$keys_after" "$name")" ] || continue
  mkdir -p "$results/$name"
  node - "$results/$name/$key.json" "$seconds" "$ROGO_REPORT_DIR/$report.json" <<'JS'
const fs = require('node:fs');
const [path, seconds, report] = process.argv.slice(2);
let counts = null;
if (fs.statSync(report, { throwIfNoEntry: false })?.isFile()) {
  const data = JSON.parse(fs.readFileSync(report, 'utf8'));
  counts = { files: (data.testResults ?? []).length, tests: data.numTotalTests ?? null };
}
const at = new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
fs.writeFileSync(path, JSON.stringify(
  { result: 'pass', at, seconds: Number.parseInt(seconds, 10), counts }, null, 2));
JS
  # shellcheck disable=SC2012 # the names are hex keys
  ls -t "$results/$name"/*.json | tail -n "+$((keep + 1))" | while IFS= read -r old; do rm -f -- "$old"; done
done <<< "$plan"

node - "$out" "$(( $(date +%s) - started ))" "$names" "$keys_before" "$(echo "$plan" | cut -f1,3)" "${ROGO_REPORT_DIR:-}" <<'JS'
const fs = require('node:fs');
const { join } = require('node:path');
const [out, wallText, namesText, keysText, reportsText, reportDir] = process.argv.slice(2);
const wall = Number.parseInt(wallText, 10);
const names = namesText.split('\n');
// `<a><separator><b>` per line, split at the first separator, as a map from a to b.
const pairs = (text, separator) => new Map(text.split('\n').filter((line) => line.includes(separator))
  .map((line) => [line.slice(0, line.indexOf(separator)), line.slice(line.indexOf(separator) + 1)]));
const keys = pairs(keysText, ' ');
const reports = pairs(reportsText, '\t');
const missing = (failure) => {
  if (failure.code !== 'ENOENT') throw failure;
};

function counts(name) {
  const report = reports.get(name) ?? '-';
  const path = join(reportDir, `${report}.json`);
  if (!reportDir || report === '-' || !fs.statSync(path, { throwIfNoEntry: false })?.isFile())
    return null;
  const data = JSON.parse(fs.readFileSync(path, 'utf8'));
  return { files: (data.testResults ?? []).length, tests: data.numTotalTests ?? null };
}
const ansi = /\x1b\[[0-9;]*[A-Za-z]/g;
const error = /(\berror\b|\bERR_|FAIL\b|✖|×|\bfailed\b|AssertionError|Error:)/i;
// A red stage's whole log, uncut, goes into this script's output: the build box keeps only that and
// removes the worktree, `.check-all/check/<stage>.log` with it.
const stages = [];
const red = [];
const redLogs = [];
for (const name of names) {
  let [result, seconds, how] = ['fail', '0', 'run'];
  try {
    [result, seconds, how] = fs.readFileSync(join(out, `${name}.result`), 'utf8').trim().split(/\s+/);
  } catch (failure) {
    missing(failure);
  }
  stages.push({ stage: name, result, seconds: Number.parseInt(seconds, 10),
    skipped: how === 'skipped', key: keys.get(name) ?? null,
    counts: how === 'run' ? counts(name) : null });
  if (result !== 'pass') {
    let first = '';
    try {
      const lines = fs.readFileSync(join(out, `${name}.log`)).toString('utf8').split('\n')
        .map((line) => line.replace(ansi, '').trimEnd());
      // A passing case's name ("ok   a failed verify prunes nothing", vitest's "✓ … failed-list.spec.ts")
      // and a "0 failed" count are not the error. Vitest's own "FAIL <file> > <test>" line names the
      // failing test, so it wins over any other hit.
      const hits = lines.filter((line) => error.test(line) && line.trim()
        && !/^\s*(ok\b|✓)/.test(line) && !/\b0 failed\b/.test(line));
      const vitestFail = hits.find((line) => /^\s*FAIL\s/.test(line));
      first = (vitestFail ?? hits[0] ?? lines.filter((line) => line.trim()).at(-1) ?? '').trim();
      redLogs.push([name, lines]);
    } catch (failure) {
      missing(failure);
    }
    red.push([name, [...first].slice(0, 200).join('')]);
  }
}
// `tree` and each stage's `key` are what the admin records a build box's pass under (8.2).
fs.writeFileSync(join(out, 'summary.json'),
  JSON.stringify({ wall, tree: keys.get('tree') ?? null, stages }, null, 2));
for (const [name, lines] of redLogs) {
  console.log(`\n── ${name}: the whole of ${out}/${name}.log ──`);
  for (const line of lines) console.log(line);
  console.log(`── end of ${name} ──`);
}
console.log();
for (const [name, first] of red) console.log(`  FAIL ${name}: ${first}  (${out}/${name}.log)`);
if (red.length > 0) {
  console.log(`check — FAILED stages: ${red.map(([name]) => name).join(' ')} (${wall}s)`);
  process.exitCode = 1;
} else {
  console.log(`check — every stage passed (${wall}s)`);
}
JS
