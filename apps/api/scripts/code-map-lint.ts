// Code map lint (code-map plan, Phase 3; the central list, functional-area-hierarchy 2.3):
// compile a repo's `_rogo/functional-area-list.yaml` and nested `_rogo/policy.yaml` files and
// report the index with everything wrong with it.
//
//   pnpm code-map:lint [path]              (default: cwd)
//   pnpm code-map:lint [path] --unclaimed  also list code no functional area covers
//
// Three severities (code-map-driven-governance/lint.ts says which finding is which):
//
//   ERROR     the map does not mean what it says — CI must refuse it.
//   WARNING   the map is stale or sloppy. The index is still usable.
//   ADVISORY  worth knowing, never failing: a read set over the bound, the older format.
//
// A policy's per-file entries (`files:`) are listed under their folder, and a `files:` path
// that does not exist, that a deeper policy governs, or that names an unknown id is an error.
//
// Exit 1 on an error or a warning; an advisory never fails. This file does the I/O — the
// findings and the listing are the pure module's.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the linted repo root */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import {
  compileAreaIndex,
  listRepoFiles,
} from '../src/governance/core/code-map-driven-governance/area-map.js';
import {
  isInvalid,
  unclaimedFiles,
} from '../src/governance/core/code-map-driven-governance/labels.js';
import {
  codeMapFindings,
  functionalAreaLines,
  isCentral,
  lintExitCode,
  type MeasuredArea,
  policyFolderLines,
  readSets,
} from '../src/governance/core/code-map-driven-governance/lint.js';
import {
  readToolingFiles,
  toolingFindings,
} from '../src/governance/core/code-map-driven-governance/tooling-exclusion.js';

// Beyond this a functional area's read set is not measured rather than reading a whole
// monorepo; the number is a lint report, not a build step.
const MAX_COST_FILES = 20_000;

const args = process.argv.slice(2);
const wantUnclaimed = args.includes('--unclaimed');
const targetArg = args.find((arg) => !arg.startsWith('--'));

// Relative args resolve against where the user ran `pnpm code-map:lint`
// (INIT_CWD), not this package's directory.
const base = process.env['INIT_CWD'] ?? process.cwd();
const target = path.resolve(base, targetArg ?? '.');

const index = await compileAreaIndex(target);

if (index.format === 'none' && index.warnings.length === 0 && index.errors.length === 0) {
  console.log(
    `No _rogo/functional-area-list.yaml or _rogo/policy.yaml files found under ${target} — nothing to lint.`,
  );
  process.exit(0);
}

const allPaths = await listRepoFiles(target);
const measured = await measure(readSets(index, allPaths));
const findings = codeMapFindings(index, allPaths, measured);

// review-gate-robustness 2b: Rogo commits its step files under `_rogo/`, and a
// repo whose formatter or linter covers them fails its own checks — in Rogo's
// dev gate and in the PR's CI alike. An error: the gate goes red on it.
const tooling = toolingFindings(
  await readToolingFiles((name) => readFile(path.join(target, name), 'utf8').catch(() => null)),
);
findings.errors.push(...tooling.map((finding) => finding.message));

console.log(`Format: ${isCentral(index) ? 'central list' : 'older format, no central list'}`);

// One block per DEFINED functional area, not per policy folder: a repo with a file in every
// directory would otherwise print the same inherited functional area dozens of times.
console.log(`\nFunctional areas (${String(measured.length)}):`);
for (const line of functionalAreaLines(index, measured)) console.log(`  ${line}`);

// Every policy FOLDER and what it resolves to — the listing above hides the folders that only
// tighten a floor, and those are exactly the ones an author needs to see spelled out.
console.log(`\nPolicy folders (${String(index.areas.length)}):`);
for (const line of policyFolderLines(index)) console.log(`  ${line}`);

// The report that makes anyone bother to author a map (R7.2): code no functional area covers
// is where risk hides. Every file, not only the source roots the error reads. Grouped by
// directory, biggest first, because a flat list of 4000 paths tells you nothing about where
// to start.
if (wantUnclaimed) printUnclaimed(unclaimedFiles(index, allPaths));

if (findings.advisories.length > 0) {
  console.log(
    `\nAdvisories (${String(findings.advisories.length)}) — worth knowing, never failing:`,
  );
  for (const advisory of findings.advisories) console.log(`  · ${advisory}`);
}

if (findings.warnings.length > 0) {
  console.error(`\nWarnings (${String(findings.warnings.length)}) — the map is stale or sloppy:`);
  for (const warning of findings.warnings) console.error(`  ! ${warning}`);
}

if (findings.errors.length > 0) {
  const invalid = isInvalid(index)
    ? ' The map is INVALID: nothing starts on its own against it.'
    : '';
  console.error(
    `\nErrors (${String(findings.errors.length)}) — the map does not mean what it says.${invalid}`,
  );
  for (const error of findings.errors) console.error(`  ✗ ${error}`);
}

console.log(`\n${String(findings.errors.length)} error(s).`);
console.log(`${String(findings.warnings.length)} warning(s).`);
console.log(`${String(findings.advisories.length)} advisory(ies) — never failing.`);

const exitCode = lintExitCode(findings);
if (exitCode === 0) console.log('\nMap is clean.');
process.exit(exitCode);

// ── I/O ─────────────────────────────────────────────────────────────────────

// Each read set's character count; every file read once, however many sets hold it. `null`
// when a set is too large to measure cheaply — a lint that takes a minute is a lint nobody runs.
async function measure(sets: { id: string; files: string[] }[]): Promise<MeasuredArea[]> {
  const sizes = new Map<string, number>();
  const sizeOf = async (filePath: string): Promise<number> => {
    const known = sizes.get(filePath);
    if (known !== undefined) return known;
    const contents = await readFile(path.join(target, filePath), 'utf8').catch(() => '');
    sizes.set(filePath, contents.length);
    return contents.length;
  };
  const out: MeasuredArea[] = [];
  for (const set of sets) {
    if (set.files.length > MAX_COST_FILES) {
      out.push({ id: set.id, files: set.files.length, chars: null });
      continue;
    }
    let chars = 0;
    for (const filePath of set.files) chars += await sizeOf(filePath);
    out.push({ id: set.id, files: set.files.length, chars });
  }
  return out;
}

function printUnclaimed(unclaimed: string[]): void {
  console.log(`\nUnclaimed (${String(unclaimed.length)} files no functional area covers):`);
  if (unclaimed.length === 0) {
    console.log('  none — every file is covered by at least one functional area.');
    return;
  }
  const byDir = new Map<string, number>();
  for (const filePath of unclaimed) {
    const dir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : '.';
    byDir.set(dir, (byDir.get(dir) ?? 0) + 1);
  }
  const ranked = [...byDir.entries()].toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [dir, count] of ranked) {
    console.log(`  ${String(count).padStart(6)}  ${dir}/`);
  }
}
