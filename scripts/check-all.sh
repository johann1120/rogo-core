#!/usr/bin/env bash
# The full gate, stage by stage, WITHOUT stopping at the first red.
#
# `pnpm check && pnpm coverage && … && pnpm e2e` meant one flaky unit test
# cancelled the e2e run that had not even started — twice in one day — and the
# operator learned nothing about e2e from a ten-minute wait. Every stage runs;
# each prints its own verdict as it finishes; the summary at the end names the
# red ones; the exit code is non-zero if any failed. Read the log as it grows
# (`pnpm check:all > /tmp/check-all.log 2>&1 &`), not at the end.
#
# Each suite runs once; run it only when the operator asks:
#   1. check — `scripts/check.sh --no-skip --coverage`: pnpm check's stages, e2e:smoke last, with the
#      api and web unit suites run once, under coverage and its thresholds, in place of their plain
#      runs.
#   2. test:real — the real-process specs (apps/api/test/_helpers/real-process-specs.ts).
#   3. test:sim — the sim suite.
#   2 and 3 are what the develop deploy runs after it on the build box (scripts/post-deploy-tests.sh)
#   and no other gate does; the design bench (paid model runs) and the slow box scripts stay there.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
cd "$here/.." || exit 2

# shellcheck source=scripts/gate-reports.sh
source "$here/gate-reports.sh"
# The full gate trusts no earlier run: every stage runs (scripts/check.sh skips none) and eslint
# lints cold (scripts/lint.sh).
export ROGO_GATE_NO_SKIP=1 ROGO_LINT_NO_CACHE=1
# pnpm check leaves e2e:smoke out where Docker does not answer; the full gate never does.
docker info > /dev/null 2>&1 || { echo "check:all: Docker does not answer — e2e:smoke cannot run" >&2; exit 2; }
[ "${ROGO_GATE_NO_E2E:-}" = 1 ] && { echo "check:all: ROGO_GATE_NO_E2E=1 — the full gate runs e2e:smoke" >&2; exit 2; }
gate_reports_open
echo "check:all — reports in $ROGO_REPORT_DIR"
all_started=$(date +%s)

logs=.check-all/all
rm -rf "$logs"
mkdir -p "$logs"

declare -a failed=()
declare -a verdicts=()
declare -a durations=()
record() {  # record <stage> <pass|fail> <seconds>
  verdicts+=("$1=$2")
  durations+=("$1=$3")
  [ "$2" = pass ] || failed+=("$1")
  echo "════════ $1: $(echo "$2" | tr '[:lower:]' '[:upper:]') (${3}s) ════════"
}

echo
echo "════════ check:all → scripts/check.sh --no-skip --coverage ════════"
started=$(date +%s)
if "$here/check.sh" --no-skip --coverage; then verdict=pass; else verdict=fail; fi
record check "$verdict" "$(($(date +%s) - started))"

# Then what the develop deploy runs after it on the build box (scripts/post-deploy-tests.sh) and
# no earlier gate does: the real-process specs, then the sim suite — one after the other, after
# check, so neither starves the other.
for suite in test:real test:sim; do
  echo
  echo "════════ check:all → $suite (logs in $logs/$suite.log) ════════"
  started=$(date +%s)
  if pnpm --filter @rogo/api "$suite" > "$logs/$suite.log" 2>&1; then verdict=pass; else
    verdict=fail
    tail -40 "$logs/$suite.log"
  fi
  record "$suite" "$verdict" "$(($(date +%s) - started))"
done

# The run's verdict, for the release bot (_plans/cr-retro/hermes-bot-platform.md, 5.1): rogo-bots'
# box-facts reads .check-all/last.json from this checkout. Written only after a whole run, at the
# commit it ran on; a working tree with changes is said so.
# `stages` stays stage → pass|fail (rogo-bots validates exactly that); the durations and the stages
# skipped on an earlier pass of the same inputs (none: check:all runs every stage) are sibling keys.
python3 - "${verdicts[@]}" -- "${durations[@]}" <<'PY' > .check-all/last.json
import json, subprocess, sys
from datetime import datetime, timezone
git = lambda *a: subprocess.run(['git', *a], capture_output=True, text=True).stdout.strip()
split = sys.argv.index('--')
stages = dict(v.split('=', 1) for v in sys.argv[1:split])
seconds = {k: int(v) for k, v in (d.split('=', 1) for d in sys.argv[split + 1:])}
print(json.dumps({
    'at': datetime.now(timezone.utc).isoformat(timespec='seconds'),
    'sha': git('rev-parse', 'HEAD'),
    'branch': git('rev-parse', '--abbrev-ref', 'HEAD'),
    'dirty': git('status', '--porcelain') != '',
    'passed': all(v == 'pass' for v in stages.values()),
    'stages': stages,
    'seconds': seconds,
    'skipped': [],
}, indent=2))
PY

echo
if [ ${#failed[@]} -eq 0 ]; then
  echo "check:all — every stage passed: ${durations[*]} (total $(($(date +%s) - all_started))s)"
  exit 0
fi
echo "check:all — FAILED stages: ${failed[*]}"
exit 1
