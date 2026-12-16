#!/usr/bin/env bash
# Tests for `scripts/gate-inventory.sh` (_plans/e2e-to-integration-tests.md 0.1): the real script,
# copied into a temp git checkout with small fake vitest and Playwright reports and a tiny mapping —
# never a gate run, never Docker.
#
#   scripts/gate-inventory.test.sh
#
# Cases:
#   1. the inventory (no flags) still lists each suite's spec files and test counts, Playwright
#      included, and `--diff` still fails on a gone spec and a dropped count;
#   2. `--map`: a kept test that passed is ok, one that did not is `not-passed`; a deleted test whose
#      spec is gone is ok, one whose spec is still in the tree is `still-present`; a target file
#      missing is `target-missing`, a named test that passed in none of the runs is `test-missing`,
#      found in the second of two comma-separated runs it is ok; `A (or B)` needs one; a `same`
#      target is the row above's;
#   3. resolution: exact, normalised (curly quotes, case, a `(part: …)` note), `${x}`/`%s`/`it.each`
#      templates, a `… (part: …)` row as a second check on the test above, a shared-contract row,
#      the file's own `File: delete` line, `test/e2e/…` read as apps/api's and Playwright's names
#      under `## web`;
#   4. a test no row names is `unresolved`: listed and counted, exit 0 — exit 1 with `--strict`;
#      a clean mapping exits 0.
# Part of `pnpm test:deploy`. Exit 0 when every case passes.

set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
T=$(cd "$(mktemp -d "${TMPDIR:-/tmp}/rogo-gate-inventory-test.XXXXXX")" && pwd -P)  # git names the real path
trap 'rm -rf "$T"' EXIT
fails=0
pass() { printf 'ok   %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; [ -z "${2:-}" ] || printf '%s\n' "$2" | sed 's/^/     /'; fails=$((fails + 1)); }
expect_exit() { # <code> <case>: the last command's exit status, in $code, with its output in $out
  if [ "$code" = "$1" ]; then pass "$2"; else fail "$2" "exit $code"$'\n'"$out"; fi
}
has() { # <case> <output> <line>...
  local name=$1 out=$2 missing=""; shift 2
  for line in "$@"; do grep -qxF -- "$line" <<< "$out" || missing+="missing: $line"$'\n'; done
  if [ -z "$missing" ]; then pass "$name"; else fail "$name" "$missing--- output:"$'\n'"$out"; fi
}

repo="$T/repo"
mkdir -p "$repo/scripts" "$repo/apps/api/test/e2e" "$repo/apps/api/test/integration" "$repo/apps/api/test/unit" \
  "$repo/apps/web/test/e2e" "$repo/apps/web/src/kit"
cp "$here/gate-inventory.sh" "$repo/scripts/gate-inventory.sh"
git -C "$repo" init -q
touch "$repo/apps/api/test/e2e/kept.e2e.spec.ts" "$repo/apps/api/test/e2e/split.e2e.spec.ts" \
  "$repo/apps/api/test/e2e/store.contract.e2e.spec.ts" "$repo/apps/api/test/integration/split.int.spec.ts" \
  "$repo/apps/api/test/unit/loop.spec.ts" "$repo/apps/web/test/e2e/page.spec.ts" "$repo/apps/web/src/kit/Page.spec.tsx"
# gone.e2e.spec.ts is deleted from the tree; store.contract.e2e.spec.ts is still there.

vitest() { # <file> then lines of `describe|title|status` on stdin
  python3 -c '
import json, sys
path, rows = sys.argv[1], [line.rstrip("\n").split("|") for line in sys.stdin if line.strip()]
print(json.dumps({"testResults": [{"name": path, "assertionResults": [
    {"ancestorTitles": [d] if d else [], "title": t, "fullName": f"{d} {t}".strip(), "status": s} for d, t, s in rows]}]}))' "$1"
}
merge() { python3 -c 'import json,sys; print(json.dumps({"testResults": [r for f in sys.argv[1:] for r in json.load(open(f))["testResults"]]}))' "$@"; }

base="$T/base"; cur="$T/cur"; more="$T/more"
mkdir -p "$base" "$cur" "$more"
vitest "$repo/apps/api/test/e2e/kept.e2e.spec.ts" > "$T/k.json" <<'EOF'
the flow (live)|walks to completed|passed
the flow (live)|walks back|passed
EOF
vitest "$repo/apps/api/test/e2e/split.e2e.spec.ts" > "$T/s.json" <<'EOF'
routes (live)|the person’s draft is listed|passed
routes (live)|a fits|passed
routes (live)|b fits|passed
routes (live)|refuses a create retry|passed
routes (live)|refuses a intake retry|passed
routes (live)|nobody mapped this|passed
routes (live)|parks and resumes|passed
routes (live)|same as before|passed
EOF
vitest "$repo/apps/api/test/e2e/gone.e2e.spec.ts" > "$T/g.json" <<'EOF'
old|a migration test|passed
EOF
vitest "$repo/apps/api/test/e2e/store.contract.e2e.spec.ts" > "$T/c.json" <<'EOF'
IStore contract — PrismaStore|saves|passed
IStore contract — PrismaStore|reads|passed
EOF
merge "$T/k.json" "$T/s.json" "$T/g.json" > "$base/api-e2e-1.json"
cp "$T/c.json" "$base/api-e2e-2.json"
cat > "$base/web-e2e.json" <<EOF
{"config": {"rootDir": "$repo/apps/web/test/e2e"}, "suites": [{"title": "page.spec.ts", "file": "page.spec.ts", "specs": [],
  "suites": [{"title": "the page", "file": "page.spec.ts", "specs": [
    {"title": "shows the rows", "file": "page.spec.ts", "tests": [{"status": "expected"}]}]}]}]}
EOF
# Current runs: the kept file again with one test failed, the integration and unit targets.
vitest "$repo/apps/api/test/e2e/kept.e2e.spec.ts" > "$cur/api-e2e-1.json" <<'EOF'
the flow (live)|walks to completed|passed
the flow (live)|walks back|failed
EOF
vitest "$repo/apps/api/test/integration/split.int.spec.ts" > "$cur/api.json" <<'EOF'
the routes|lists the person's draft with its owner|passed
EOF
vitest "$repo/apps/api/test/unit/loop.spec.ts" > "$more/api.json" <<'EOF'
the loop|fits each mode|passed
EOF

cat > "$T/inventory.md" <<'EOF'
# Inventory

## api

### test/e2e/kept.e2e.spec.ts
File: keep — the kept set
| it | destination | target test | reason |
|---|---|---|---|
| the flow (live) > walks to completed | keep | — | kept |
| the flow (live) > walks back | keep | — | kept |

### apps/api/test/e2e/split.e2e.spec.ts
File: split — routes and a loop
| it | destination | target test | reason |
|---|---|---|---|
| Routes (live) > the person's draft is listed (part: the route) | equivalent | `test/integration/split.int.spec.ts` > "the routes > lists the person’s draft" | same |
| … (part: the owner) | integration | test/integration/split.int.spec.ts > "the routes > shows the owner" (extend) | new it |
| routes (live) > ${mode} fits (mode = a, b) | equivalent | test/unit/loop.spec.ts > "fits each mode" | loop |
| routes (live) > refuses a %s retry (it.each create/intake) | unit | test/unit/retry.spec.ts (new) | not written |
| routes (live) > same as before | unit | same | same |
| routes (live) > parks and resumes | sim | test/sim/park.sim.spec.ts (new; or `loop.spec.ts`) | either |

### apps/api/test/e2e/gone.e2e.spec.ts
File: delete — a migration test
| it | destination | target test | reason |
|---|---|---|---|

### apps/api/test/e2e/store.contract.e2e.spec.ts
File: delete — Prisma half of the Store contract
| it | destination | target test | reason |
|---|---|---|---|
| describeStoreContract (Store, 2 its) | delete | — | fake half runs |

## web

### apps/web/test/e2e/page.spec.ts
File: web-component — the page
| it | destination | target test | reason |
|---|---|---|---|
| the page > shows the rows | web-component | `web/src/kit/Page.spec.tsx` | jsdom |

## Summary

| it | destination | target test | reason |
|---|---|---|---|
| not a row | delete | — | ignored |
EOF

cd "$repo" || exit 1

# 1. the inventory and --diff, unchanged
out=$(scripts/gate-inventory.sh "$base")
if python3 -c '
import json, sys
s = json.load(sys.stdin)["suites"]
assert s["api-e2e-1"]["files"] == {"apps/api/test/e2e/gone.e2e.spec.ts": 1, "apps/api/test/e2e/kept.e2e.spec.ts": 2,
                                   "apps/api/test/e2e/split.e2e.spec.ts": 8}, s["api-e2e-1"]
assert s["api-e2e-1"]["tests"] == 11 and s["api-e2e-2"]["tests"] == 2
assert s["web-e2e"] == {"files": {"apps/web/test/e2e/page.spec.ts": 1}, "tests": 1}, s["web-e2e"]' <<< "$out"; then
  pass "inventory: spec files and counts per suite, Playwright included"
else
  fail "inventory: spec files and counts per suite, Playwright included" "$out"
fi
mkdir -p "$T/one-shard" && cp "$base/api-e2e-1.json" "$T/one-shard/"
scripts/gate-inventory.sh "$T/one-shard" > "$T/base-inventory.json"
out=$(scripts/gate-inventory.sh "$cur" --diff "$T/base-inventory.json" --only api-e2e); code=$?
if [ "$code" = 1 ] && grep -qxF 'DIFF api-e2e: spec gone: apps/api/test/e2e/split.e2e.spec.ts' <<< "$out" \
  && grep -qxF 'DIFF api-e2e: tests 11 -> 2' <<< "$out"; then
  pass "--diff: a gone spec and a dropped count fail"
else
  fail "--diff: a gone spec and a dropped count fail" "exit $code"$'\n'"$out"
fi

# 2 + 3. the mapping
out=$(scripts/gate-inventory.sh "$cur,$more" --map "$T/inventory.md" --baseline "$base"); code=$?
expect_exit 1 "--map: exit 1 on a failed check"
s=apps/api/test/e2e/split.e2e.spec.ts
has "--map: the summary per destination and outcome" "$out" \
  'baseline tests: 14, checks: 15, mapping rows no baseline test landed on: 0' \
  'keep: not-passed 1, ok 1' \
  'delete: ok 1, still-present 2' \
  'equivalent: ok 3' \
  'integration: test-missing 1' \
  'unit: target-missing 3' \
  'sim: ok 1' \
  'web-component: ok 1' \
  'unresolved: unresolved 1'
has "--map: keep, delete, target and named-test failures" "$out" \
  'MAP not-passed apps/api/test/e2e/kept.e2e.spec.ts :: the flow (live) > walks back -> —' \
  'MAP still-present apps/api/test/e2e/store.contract.e2e.spec.ts :: IStore contract — PrismaStore > saves -> —' \
  'MAP still-present apps/api/test/e2e/store.contract.e2e.spec.ts :: IStore contract — PrismaStore > reads -> —' \
  "MAP test-missing $s :: routes (live) > the person’s draft is listed -> apps/api/test/integration/split.int.spec.ts > \"the routes > shows the owner\"" \
  "MAP target-missing $s :: routes (live) > refuses a create retry -> apps/api/test/unit/retry.spec.ts" \
  "MAP target-missing $s :: routes (live) > refuses a intake retry -> apps/api/test/unit/retry.spec.ts" \
  "MAP target-missing $s :: routes (live) > same as before -> apps/api/test/unit/retry.spec.ts" \
  "MAP unresolved $s :: routes (live) > nobody mapped this -> no row names the test"
if grep -q 'gone.e2e.spec.ts\|parks and resumes\|fits\|shows the rows' <<< "$out"; then
  fail "--map: a whole-file delete, an \`(or …)\` target, a loop row found in the second run and a web row pass" "$out"
else
  pass "--map: a whole-file delete, an \`(or …)\` target, a loop row found in the second run and a web row pass"
fi
out=$(scripts/gate-inventory.sh "$cur" --map "$T/inventory.md" --baseline "$base")
has "--map: a named test in none of the runs is test-missing" "$out" \
  "MAP test-missing $s :: routes (live) > a fits -> apps/api/test/unit/loop.spec.ts > \"fits each mode\""

# 4. unresolved alone exits 0; --strict makes it fail
python3 - "$base/api-e2e-1.json" "$T/clean" <<'PY'
import json, os, sys
report = json.load(open(sys.argv[1]))
report['testResults'] = [r for r in report['testResults'] if r['name'].endswith('kept.e2e.spec.ts')]
report['testResults'][0]['assertionResults'] = report['testResults'][0]['assertionResults'][:1]
os.makedirs(sys.argv[2])
json.dump(report, open(os.path.join(sys.argv[2], 'api-e2e-1.json'), 'w'))
PY
vitest "$repo/apps/api/test/e2e/split.e2e.spec.ts" > "$T/clean/api-e2e-2.json" <<'EOF'
routes (live)|nobody mapped this|passed
EOF
out=$(scripts/gate-inventory.sh "$cur" --map "$T/inventory.md" --baseline "$T/clean"); code=$?
if [ "$code" = 0 ] && grep -qxF 'unresolved: unresolved 1' <<< "$out" && grep -qxF 'keep: ok 1' <<< "$out"; then
  pass "--map: only unresolved left exits 0"
else
  fail "--map: only unresolved left exits 0" "exit $code"$'\n'"$out"
fi
out=$(scripts/gate-inventory.sh "$cur" --map "$T/inventory.md" --baseline "$T/clean" --strict); code=$?
expect_exit 1 "--map --strict: unresolved fails"
out=$(scripts/gate-inventory.sh "$cur" --map "$T/inventory.md" --baseline "$T/clean" --only nothing-e2e); code=$?
if [ "$code" = 0 ] && grep -q '^baseline tests: 0,' <<< "$out"; then
  pass "--map --only: only the named baseline suites"
else
  fail "--map --only: only the named baseline suites" "exit $code"$'\n'"$out"
fi
out=$(scripts/gate-inventory.sh "$cur" --map "$T/inventory.md" 2>&1); code=$?
expect_exit 2 "--map without --baseline is refused (exit 2)"

if [ "$fails" -gt 0 ]; then
  printf '%s failed\n' "$fails"
  exit 1
fi
echo "all gate-inventory cases passed"
