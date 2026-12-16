#!/usr/bin/env bash
# What a gate run actually ran: per suite, its spec files and its test count, read from the run's
# JSON reports (`.check-all/reports/<run>/`, written by every vitest script and Playwright while
# ROGO_REPORT_DIR is set — scripts/gate-reports.sh).
#
#   scripts/gate-inventory.sh [<run-dir>]                    # the inventory as JSON (default: newest run)
#   scripts/gate-inventory.sh [<run-dir>] --diff <baseline>  # exit 1 when a spec file is gone or a
#                                                            # suite's test count dropped
#   scripts/gate-inventory.sh [<run-dir>] --diff <baseline> --only api,web,replay
#   scripts/gate-inventory.sh <run-dir>[,<run-dir>...] --map <inventory.md> --baseline <baseline-run-dir>
#                             [--only api-e2e,web-e2e] [--strict]
#
# A coverage report (`api-coverage`, `web-coverage`) stands for its plain suite (`api`, `web`) in a
# diff, and the api e2e suite's per-shard reports (`api-e2e-<n>`, `api-e2e-last`; scripts/e2e-stack.sh)
# are added up into `api-e2e`; a spec file run on two shards counts once per run. Without --only, every suite of the baseline must be in the run; with it, only those named.
# The baseline: _wip/faster-check-gates/inventory-baseline.json (_plans/faster-check-gates.md 1.3).
#
# --map compares through a mapping, not file counts (_plans/e2e-to-integration-tests.md 0.1): every
# test of the baseline run's reports (by default its suites named `*e2e*`; --only names others) is
# found in the mapping (`### <spec>` sections, a `File: <dest> — …` line, a `| it | destination |
# target test | reason |` table; _plans/e2e-to-integration-tests/inventory.md) — by its exact name,
# then normalised (quotes, spaces, case, a trailing `(part: …)`-style note), then as a loop or
# template row (`${x}`, `%s`, `$label`, `…`, `it.each(…) '…'`), then by its title alone, then a
# shared-contract row (`describe…Contract (…)`), then the file's own `File: keep|delete|equivalent`
# line — and each row it lands on is checked against the current run(s) and the tree:
#   keep     the same test passed in the current run(s)
#   delete   its spec file is gone from the tree
#   equivalent|integration|sim|unit|browser|web-component
#            every target file the row names exists (`A (or B)`: either), and every test it names
#            (quoted) passed in the current run(s) under a name containing it
# A test no row covers, or a row naming no destination or no target file, is `unresolved`.
# Prints a count per destination and outcome, then `MAP <outcome> <file> :: <test> -> <target>`
# for every check that failed or is unresolved, and `MAP unused-row <spec> :: <it>` for a row no
# baseline test landed on (a hint, never a failure). Exit 1 when a keep/delete/target check failed
# (or, with --strict, anything is unresolved), else 0.
set -euo pipefail

root=$(git rev-parse --show-toplevel)
run=""
baseline=""
only=""
map=""
map_baseline=""
strict=""
while [ $# -gt 0 ]; do
  case "$1" in
    --diff) baseline=$2; shift 2 ;;
    --only) only=$2; shift 2 ;;
    --map) map=$2; shift 2 ;;
    --baseline) map_baseline=$2; shift 2 ;;
    --strict) strict=1; shift ;;
    -h|--help) sed -n '2,35p' "$0"; exit 0 ;;
    *) run=$1; shift ;;
  esac
done
if [ -z "$run" ]; then
  run=$(find "$root/.check-all/reports" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | sort | tail -1)
  [ -n "$run" ] || { echo "gate-inventory: no run under .check-all/reports" >&2; exit 2; }
fi
if [ -n "$map" ]; then
  [ -n "$map_baseline" ] || { echo "gate-inventory: --map needs --baseline <run-dir>" >&2; exit 2; }
  [ -f "$map" ] || { echo "gate-inventory: no such mapping: $map" >&2; exit 2; }
  [ -d "$map_baseline" ] || { echo "gate-inventory: no such run folder: $map_baseline" >&2; exit 2; }
  IFS=',' read -r -a runs <<< "$run"
  for dir in "${runs[@]}"; do
    [ -d "$dir" ] || { echo "gate-inventory: no such run folder: $dir" >&2; exit 2; }
  done
else
  [ -d "$run" ] || { echo "gate-inventory: no such run folder: $run" >&2; exit 2; }
fi

# The readers, shared by every mode: a report's spec files with their test counts, and its tests.
readers=$(cat <<'PY'
import json, os, re, subprocess, sys

def rel(path):
    return os.path.relpath(path, root) if os.path.isabs(path) else path

def vitest(report):
    files, cases = {}, []
    for result in report.get('testResults', []):
        path = rel(result['name'])
        files[path] = len(result.get('assertionResults', []))
        for test in result.get('assertionResults', []):
            cases.append({'file': path, 'name': ' > '.join(test.get('ancestorTitles', []) + [test['title']]),
                          'title': test['title'], 'passed': test.get('status') == 'passed'})
    return files, cases

def playwright(report):
    files, cases = {}, []
    def walk(suite, titles):
        for spec in suite.get('specs', []):
            path = rel(os.path.join(report['config']['rootDir'], spec['file']))
            files[path] = files.get(path, 0) + len(spec.get('tests', []))
            for test in spec.get('tests', []):
                cases.append({'file': path, 'name': ' > '.join(titles + [spec['title']]), 'title': spec['title'],
                              'passed': test.get('status') in ('expected', 'flaky')})
        for child in suite.get('suites', []):
            walk(child, titles + [child['title']])
    for suite in report.get('suites', []):
        walk(suite, [])   # a top-level suite is the spec file itself, not a describe
    return files, cases

def read_run(run):
    reports = {}
    for name in sorted(os.listdir(run)):
        if not name.endswith('.json'):
            continue
        with open(os.path.join(run, name)) as fh:
            report = json.load(fh)
        reports[name[:-5]] = playwright(report) if 'config' in report and 'suites' in report else vitest(report)
    return reports

def plain(suite):
    if suite.endswith('-coverage'):
        return suite[:-len('-coverage')]
    return 'api-e2e' if suite.startswith('api-e2e-') else suite
PY
)

inventory_mode=$(cat <<'PY'
root, run, baseline, only = sys.argv[1:5]

inventory = {}
for name, (files, _) in read_run(run).items():
    inventory[name] = {'files': dict(sorted(files.items())), 'tests': sum(files.values())}

if not baseline:
    print(json.dumps({'run': os.path.basename(run), 'suites': inventory}, indent=2))
    sys.exit(0)

with open(baseline) as fh:
    base = json.load(fh)['suites']

ran, twice = {}, []
for suite, data in inventory.items():
    name = plain(suite)
    if name != 'api-e2e':
        ran.setdefault(name, data)
        continue
    merged = ran.setdefault(name, {'files': {}, 'tests': 0})
    twice += [f'{name}: spec ran on two shards: {path}' for path in data['files'] if path in merged['files']]
    merged['files'].update(data['files'])
    merged['tests'] += data['tests']
# A baseline taken from a check:all run holds a coverage suite beside its plain one; the plain one
# is the suite, as on the run's side.
base = {name: data for name, data in base.items() if plain(name) == name or plain(name) not in base}
base = {plain(name): data for name, data in base.items()}
wanted = only.split(',') if only else sorted(base)
problems = list(twice)
for suite in wanted:
    if suite not in base:
        problems.append(f'{suite}: not in the baseline')
        continue
    if suite not in ran:
        problems.append(f'{suite}: did not run')
        continue
    gone = sorted(set(base[suite]['files']) - set(ran[suite]['files']))
    for path in gone:
        problems.append(f'{suite}: spec gone: {path}')
    if ran[suite]['tests'] < base[suite]['tests']:
        problems.append(f"{suite}: tests {base[suite]['tests']} -> {ran[suite]['tests']}")
    print(f"{suite}: {len(ran[suite]['files'])} files, {ran[suite]['tests']} tests "
          f"(baseline {len(base[suite]['files'])} files, {base[suite]['tests']} tests)")
for problem in problems:
    print(f'DIFF {problem}')
sys.exit(1 if problems else 0)
PY
)

map_mode=$(cat <<'PY'
root, runs, mapping, base_dir, only, strict = sys.argv[1:7]
KINDS = ['keep', 'delete', 'equivalent', 'integration', 'sim', 'unit', 'browser', 'web-component']
TARGET_KINDS = KINDS[2:]

def norm(text):
    text = text.replace('’', "'").replace('‘', "'").replace('“', '"').replace('”', '"')
    text = text.replace(' ', ' ').replace('`', '')
    text = re.sub(r'\s+>\s+', ' ', text)
    return re.sub(r'\s+', ' ', text).strip().lower()

# --- the mapping ------------------------------------------------------------------------------
def spec_path(path, area):
    """A section's spec, repo-relative: `test/…` is apps/api's or apps/web's (whichever has it; the
    `## web` part of the file otherwise), `web/…` is apps/web/."""
    path = path.strip('`').strip()
    if path.startswith('apps/'):
        return path
    if path.startswith('web/'):
        return 'apps/' + path
    for app in ('api', 'web'):
        if os.path.exists(os.path.join(root, 'apps', app, path)):
            return f'apps/{app}/{path}'
    return f'apps/{area}/{path}'

def cells(line):
    return [cell.strip() for cell in line.strip().strip('|').split('|')]

def load(mapping):
  sections, area, current, table = {}, 'api', None, False
  with open(mapping) as fh:
    for line in fh:
        line = line.rstrip('\n')
        if line.startswith('## '):
            area = 'web' if line[3:].strip().lower().startswith('web') else 'api'
            current, table = None, False
        elif line.startswith('### '):
            path = spec_path(line[4:], area)
            current = sections.setdefault(path, {'area': area, 'file': '', 'rows': []})
            table = False
        elif current is None:
            continue
        elif line.startswith('File:'):
            current['file'] = line[5:].strip()
        elif line.startswith('|'):
            row = cells(line)
            if row[:2] == ['it', 'destination']:
                table = True
            elif table and not re.fullmatch(r'[-: |]+', line) and len(row) >= 3:
                it, previous = row[0], current['rows'][-1]['it'] if current['rows'] else ''
                # `… (part: …)` is the row above's test again, and so is `… > x… (part: …)` when the
                # test above starts with x; `… > y` is its describe with test y.
                if it.startswith('…') and previous:
                    rest = it[1:].lstrip()
                    describe, _, title = strip_notes(previous).rpartition(' > ')
                    short = strip_notes(rest[1:].strip()) if rest.startswith('>') else ''
                    if not rest.startswith('>'):
                        it = strip_notes(previous) + ' ' + rest
                    elif short.endswith('…') and title.startswith(short[:-1].strip()):
                        it = strip_notes(previous) + ' ' + rest[1:].strip()[len(short):].strip()
                    else:
                        it = describe + ' ' + rest
                target = row[2]
                # A target of `same` is the row above's target.
                if re.match(r'same\b', target.strip('` ').lower()) and not PATH.search(target) and current['rows']:
                    target = current['rows'][-1]['target']
                current['rows'].append({'it': it, 'dest': row[1], 'target': target, 'seen': False})
        else:
            table = False if not line.strip() else table
  return sections

# --- matching a test name against a row -------------------------------------------------------
def strip_notes(text):
    """Drop trailing notes: `x (part: …)`, `x (it.each a/b)`, `x (CAP=6)`, `x — [functional: …]`."""
    text = re.sub(r'\s+—\s+\[[^\]]*\]$', '', text.strip())
    while text.endswith(')'):
        depth = 0
        for i in range(len(text) - 1, -1, -1):
            depth += {')': 1, '(': -1}.get(text[i], 0)
            if depth == 0:
                break
        if depth != 0 or i == 0:
            break
        text = text[:i].rstrip()
    return text

HOLE = re.compile(r'\$\{[^}]*\}|%[sdifjo#]|\$\w+|…|\.\.\.')

def segment(part):
    """`it.each([...]) 'x %s'`, `for each t: `x ${t}``, `describe.each(...) y`: the test's own words."""
    part = part.strip()
    each = re.match(r'(?:it|test|describe)\.each\s*', part)
    if each:
        rest, depth = part[each.end():], 0
        if rest.startswith('('):
            for i, ch in enumerate(rest):
                depth += {'(': 1, ')': -1}.get(ch, 0)
                if depth == 0:
                    rest = rest[i + 1:]
                    break
        part = rest.strip() or '…'
    elif re.match(r'for\b[^:]*:\s', part):
        part = part.split(':', 1)[1].strip()
    quoted = re.fullmatch(r"`([^`]+)`|'([^']+)'(\s*\(.*\))?", part)
    return (quoted.group(1) or quoted.group(2)) if quoted else part

def pattern(text, loose=False):
    """A row's or a target's test name as a regex: holes are wildcards; `loose`, each `describe > it`
    part need only appear, in order (a named test is contained in a name, not the name)."""
    text = (' … ' if loose else ' > ').join(segment(part) for part in text.split(' > '))
    out, last = [], 0
    for hole in HOLE.finditer(text):
        out.append(re.escape(norm(text[last:hole.start()])))
        out.append('.*')
        last = hole.end()
    out.append(re.escape(norm(text[last:])))
    # norm() trims each literal; let the joins absorb spaces either side of a hole.
    return re.compile(r'\s*'.join(p for p in out if p))

def levels(row):
    """(exact, normalised, template, title-only) matchers for one row."""
    it, bare = row['it'], strip_notes(row['it'])
    names = {norm(it), norm(bare)}
    templates = [pattern(it), pattern(bare)]
    title = pattern(bare.rsplit(' > ', 1)[-1])
    return (lambda case: case['name'] == it,
            lambda case: norm(case['name']) in names,
            lambda case: any(t.fullmatch(norm(case['name'])) for t in templates),
            lambda case: ' > ' in bare and title.fullmatch(norm(case['title'])) is not None)

def contract_row(row):
    """`describePortContract (Port, 9 its)`, `stepInsRetirementContract (…)`: a shared contract call."""
    return ' > ' not in row['it'] and re.match(r'[A-Za-z_]\w*\s*\(', row['it']) is not None

def resolve(case):
    section = sections.get(case['file'])
    if section is None:
        return None, 'no section for the spec in the mapping'
    rows = [(row, levels(row)) for row in section['rows']]
    for level in range(4):
        hits = [row for row, matchers in rows if matchers[level](case)]
        if hits:
            return hits, None
    hits = [row for row in section['rows'] if contract_row(row)]
    if hits:
        return hits, None
    whole = section['file'].split()[0].strip('.,—:').lower() if section['file'] else ''
    if whole in ('keep', 'delete', 'equivalent'):
        return [{'it': '(File: ' + section['file'] + ')', 'dest': whole, 'target': section['file'], 'seen': True}], None
    return None, 'no row names the test'

# --- the targets of a row ---------------------------------------------------------------------
PATH = re.compile(r'[\w@.\-\[\]()/]*\w\.(?:tsx|ts|mts|sh)\b')
QUOTED = re.compile(r'"((?:[^"\\]|\\.)*)"|“([^”]*)”')

TREE = []
def tree():
    if not TREE:
        TREE.extend(subprocess.run(['git', '-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', 'apps'],
                                   check=True, capture_output=True, text=True).stdout.split('\n'))
    return TREE

def target_path(path, area, previous):
    """A target, repo-relative: `apps/…` as written, `web/…` apps/web's, `test/…` and `sim/…` the
    section's app's, `.fake.spec.ts` the sibling of the path before it, a bare or partial path the
    tree's file ending in it (the section's app first)."""
    path = path.lstrip('(')
    if path.startswith('.') and previous:
        path = os.path.join(os.path.dirname(previous), os.path.basename(previous).split('.')[0] + path)
    if path.startswith('apps/') and os.path.exists(os.path.join(root, path)):
        return path
    candidates = []
    if path.startswith('web/'):
        candidates.append('apps/' + path)
    if '/' not in path and previous:
        candidates.append(os.path.join(os.path.dirname(previous), path))
    apps = ['api', 'web'] if area == 'api' else ['web', 'api']
    for app in apps:
        candidates += [f'apps/{app}/{path}', f'apps/{app}/test/{path}']
    candidates.append(path)
    for candidate in candidates:
        if os.path.exists(os.path.join(root, candidate)):
            return candidate
    tail = path[len('web/'):] if path.startswith('web/') else path
    ends = sorted((not f.startswith(f'apps/{area}/'), f) for f in tree() if f.endswith('/' + tail))
    if ends:
        return ends[0][1]
    return path if path.startswith('apps/') else candidates[0]

def targets(text, area):
    """[[(path, named tests), …]]: every group must hold; in a group (`A (or B)`) any one may."""
    groups, previous = [], None
    found = list(PATH.finditer(text))
    for i, match in enumerate(found):
        path = target_path(match.group(0), area, previous)
        previous = path
        tail = text[match.end():found[i + 1].start() if i + 1 < len(found) else len(text)]
        names = [(a or b).replace('\\"', '"') for a, b in QUOTED.findall(tail)]
        before = text[found[i - 1].end():match.start()] if i else ''
        if groups and re.search(r'\bor\b', before):
            groups[-1].append((path, names))
        else:
            groups.append([(path, names)])
    return groups

sections = load(mapping)

# --- the runs -----------------------------------------------------------------------------------
wanted = set(only.split(',')) if only else None
base_cases = {}
for suite, (_, cases) in read_run(base_dir).items():
    if (plain(suite) not in wanted) if wanted else ('e2e' not in suite):
        continue
    for case in cases:
        base_cases.setdefault((case['file'], case['name']), case)
passed = set()
for dir in runs.split(','):
    for _, cases in read_run(dir).values():
        passed.update((case['file'], norm(case['name'])) for case in cases if case['passed'])
passed_names = sorted({name for _, name in passed})

def ran(name):
    """A passing test whose name contains `name` (`> x`: x under the describe named before it)."""
    want = pattern(name.strip().lstrip('>').strip(), loose=True)
    return any(want.search(have) for have in passed_names)

# --- the checks ---------------------------------------------------------------------------------
counts, failures, unresolved = {}, [], []
def count(dest, outcome):
    counts.setdefault(dest, {}).setdefault(outcome, 0)
    counts[dest][outcome] += 1

for (path, name), case in sorted(base_cases.items()):
    rows, why = resolve(case)
    if rows is None:
        count('unresolved', 'unresolved')
        unresolved.append(f'MAP unresolved {path} :: {name} -> {why}')
        continue
    area = sections[path]['area']
    for row in rows:
        row['seen'] = True
        kinds = [k for k in KINDS if re.search(r'(?<![\w-])' + re.escape(k) + r'(?![\w-])', row['dest'].lower())]
        aimed = [k for k in kinds if k in TARGET_KINDS]
        target = re.sub(r'\s+', ' ', row['target']) or '—'
        if aimed:
            dest = '+'.join(aimed)
            groups = targets(row['target'], area)
            if not groups:
                count(dest, 'unresolved')
                unresolved.append(f'MAP unresolved {path} :: {name} -> names no target file: {target}')
                continue
            def there(path):
                return os.path.exists(os.path.join(root, path))
            missing = [' or '.join(p for p, _ in group) for group in groups if not any(there(p) for p, _ in group)]
            absent = ['; '.join(f'{p} > "{n}"' for p, names in group for n in names if not ran(n))
                      for group in groups
                      if not any(there(p) and all(ran(n) for n in names) for p, names in group)]
            if missing:
                count(dest, 'target-missing')
                failures.append(f'MAP target-missing {path} :: {name} -> {"; ".join(missing)}')
            elif absent:
                count(dest, 'test-missing')
                failures.append(f'MAP test-missing {path} :: {name} -> {"; ".join(absent)}')
            else:
                count(dest, 'ok')
        elif kinds == ['keep']:
            if (path, norm(name)) in passed:
                count('keep', 'ok')
            else:
                count('keep', 'not-passed')
                failures.append(f'MAP not-passed {path} :: {name} -> {target}')
        elif kinds == ['delete']:
            if os.path.exists(os.path.join(root, path)):
                count('delete', 'still-present')
                failures.append(f'MAP still-present {path} :: {name} -> {target}')
            else:
                count('delete', 'ok')
        else:
            count('unresolved', 'unresolved')
            unresolved.append(f"MAP unresolved {path} :: {name} -> destination '{row['dest']}'")

unused = [f"MAP unused-row {path} :: {row['it']}" for path, section in sorted(sections.items())
          for row in section['rows'] if not row['seen']]
rows_unused = len(unused)
checks = sum(sum(v.values()) for v in counts.values())
print(f'baseline tests: {len(base_cases)}, checks: {checks}, mapping rows no baseline test landed on: {rows_unused}')
for dest in sorted(counts):
    print(f'{dest}: ' + ', '.join(f'{outcome} {n}' for outcome, n in sorted(counts[dest].items())))
for line in failures + unresolved + unused:
    print(line)
sys.exit(1 if failures or (strict and unresolved) else 0)
PY
)

if [ -n "$map" ]; then
  python3 -c "$readers"$'\n'"$map_mode" "$root" "$run" "$map" "$map_baseline" "$only" "$strict"
else
  python3 -c "$readers"$'\n'"$inventory_mode" "$root" "$run" "$baseline" "$only"
fi
