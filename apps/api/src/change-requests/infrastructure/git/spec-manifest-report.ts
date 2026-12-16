// The spec manifest of a managed required script (developer-loop-speed-and-
// judge-convergence 5.5/5.6), on the runner's side: written into the lease's
// private state dir, then accounted for from the JSON reports the run wrote into
// its owned report directory. The script selects and runs the files; the runner
// does not trust that it did — a manifest file is `passed` only when a report of
// this run says a test in it executed and none failed. Every JSON report in the
// directory counts: the stack's `api-e2e.json` and `web-e2e.json`, and for the
// specs `scripts/e2e-stack.sh` runs without the stack, `api.json` (integration),
// `sim.json` and `web.json` (web unit).
//
// Paths derive from the server-issued worktree and the runner-owned state dir.
/* eslint-disable security/detect-non-literal-fs-filename */

import { chmod, lstat, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { isRecord } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../logger.js';
import { isInsideRoot } from '../../../shared/core/domain/fs-paths.js';
import { specPathProblem } from '../../../shared/core/domain/spec-path.js';
import { noteFsFailure } from '../../../shared/infrastructure/git/git-failure.js';
import {
  SPEC_MANIFEST_MAX_FILES,
  type SpecManifestEntry,
} from '../../core/domain/spec-manifest.js';

const SPEC_MANIFEST_FILE = 'specs.txt';
const REPORT_MAX_BYTES = 16 * 1024 * 1024;
const REPORT_MAX_FILES = 16;

export interface PreparedSpecManifest {
  // Every requested file, in order, with the ones the runner refuses up front.
  files: string[];
  invalid: string[];
  missing: string[];
}

// Below the root: the delivered tree's root itself is no file of it.
function within(root: string, target: string): boolean {
  return isInsideRoot(root, target, { rootCounts: false });
}

// A manifest file must be a regular file of the delivered tree — a symlink
// counts only when it resolves to a file inside the tree.
async function inTree(root: string, file: string): Promise<boolean> {
  const target = path.resolve(root, file);
  if (!within(root, target)) return false;
  try {
    const info = await lstat(target);
    if (!info.isSymbolicLink()) return info.isFile();
    const resolved = await realpath(target);
    if (!within(await realpath(root), resolved)) return false;
    const destination = await lstat(resolved);
    return destination.isFile();
  } catch (error) {
    // Not in the tree: refused by the manifest, which names the file.
    noteFsFailure(error, { op: 'spec_manifest.in_tree', path: file });
    return false;
  }
}

export async function prepareSpecManifest(
  root: string,
  requested: readonly string[],
): Promise<PreparedSpecManifest> {
  const files = requested.slice(0, SPEC_MANIFEST_MAX_FILES);
  // The submit gates' own rule (`specPathProblem`), the path alone: the runner is handed the
  // manifest, not the repository's spec patterns, so a file they would not match still runs.
  const invalid = files.filter((file) => specPathProblem(file, null) !== null);
  const missing: string[] = [];
  for (const file of files) {
    if (!invalid.includes(file) && !(await inTree(root, file))) missing.push(file);
  }
  return { files, invalid, missing };
}

// The entries a run that never started (or never reported) still owes.
export function unrunManifest(prepared: PreparedSpecManifest): SpecManifestEntry[] {
  return prepared.files.map((file): SpecManifestEntry => {
    if (prepared.invalid.includes(file)) return { file, status: 'invalid' };
    if (prepared.missing.includes(file)) return { file, status: 'missing' };
    return { file, status: 'not_run' };
  });
}

// One repository-relative path per line, mode 600, inside the lease's state dir.
export async function writeSpecManifest(state: string, files: readonly string[]): Promise<string> {
  const file = path.join(state, SPEC_MANIFEST_FILE);
  await writeFile(file, files.map((entry) => `${entry}\n`).join(''), { mode: 0o600, flag: 'wx' });
  await chmod(file, 0o600);
  return file;
}

interface Reported {
  executed: number;
  failed: number;
}

type ReportedSpecs = Map<string, Reported>;

function note(specs: ReportedSpecs, file: string, executed: number, failed: number): void {
  const row = specs.get(file) ?? { executed: 0, failed: 0 };
  row.executed += executed;
  row.failed += failed;
  specs.set(file, row);
}

// vitest / jest JSON: `testResults[].name` is the file's absolute path.
function readVitest(
  report: Record<string, unknown>,
  relative: (absolute: string) => string | null,
  specs: ReportedSpecs,
): void {
  const results = report['testResults'];
  if (!Array.isArray(results)) return;
  for (const entry of results) {
    if (!isRecord(entry) || typeof entry['name'] !== 'string') continue;
    const file = relative(entry['name']);
    if (file === null) continue;
    const assertions = Array.isArray(entry['assertionResults']) ? entry['assertionResults'] : [];
    const statuses = assertions.map((row) => (isRecord(row) ? row['status'] : undefined));
    const executed = statuses.filter((status) => status === 'passed' || status === 'failed').length;
    const failed =
      statuses.filter((status) => status === 'failed').length +
      (entry['status'] === 'failed' && !statuses.includes('failed') ? 1 : 0);
    note(specs, file, executed, failed);
  }
}

// Playwright JSON: `config.rootDir` + nested `suites[].specs[].file`.
function readPlaywright(
  report: Record<string, unknown>,
  relative: (absolute: string) => string | null,
  specs: ReportedSpecs,
): void {
  const config = report['config'];
  const rootDir = isRecord(config) ? config['rootDir'] : undefined;
  if (typeof rootDir !== 'string' || !path.isAbsolute(rootDir)) return;
  const visit = (suite: unknown, depth: number): void => {
    if (!isRecord(suite) || depth > 32) return;
    for (const spec of list(suite['specs'])) readPlaywrightSpec(spec, rootDir, relative, specs);
    for (const child of list(suite['suites'])) visit(child, depth + 1);
  };
  for (const suite of list(report['suites'])) visit(suite, 0);
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function readPlaywrightSpec(
  spec: unknown,
  rootDir: string,
  relative: (absolute: string) => string | null,
  specs: ReportedSpecs,
): void {
  if (!isRecord(spec) || typeof spec['file'] !== 'string') return;
  const file = relative(path.resolve(rootDir, spec['file']));
  if (file === null) return;
  for (const test of list(spec['tests'])) {
    if (!isRecord(test)) continue;
    const ran = list(test['results']).some(
      (result) =>
        isRecord(result) && typeof result['status'] === 'string' && result['status'] !== 'skipped',
    );
    note(specs, file, ran ? 1 : 0, test['status'] === 'unexpected' ? 1 : 0);
  }
}

// Every JSON report this run wrote into its owned directory, by file. The
// directory is created fresh for each lease run (`prepareBrowserReport`), so
// nothing in it predates the run; a symlink or a report over the size budget is
// not read.
export async function reportedSpecs(reportDir: string, root: string): Promise<ReportedSpecs> {
  const specs: ReportedSpecs = new Map();
  const canonical = await realpath(root).catch((error: unknown) => {
    getLogger().debug({ err: error }, 'spec_manifest.root_unresolved');
    return root;
  });
  const roots = [...new Set([path.resolve(root), canonical])];
  const relative = (absolute: string): string | null => {
    for (const base of roots) {
      const target = path.resolve(absolute);
      if (within(base, target)) return path.relative(base, target).split(path.sep).join('/');
    }
    return null;
  };
  const names = await readdir(reportDir).catch((error: unknown) => {
    // No report directory: no report, every manifest file stays not_run.
    noteFsFailure(error, { op: 'spec_manifest.report_dir', path: reportDir });
    return [] as string[];
  });
  for (const name of names
    .filter((entry) => entry.endsWith('.json'))
    .toSorted((a, b) => a.localeCompare(b))
    .slice(0, REPORT_MAX_FILES)) {
    const file = path.join(reportDir, name);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.size > REPORT_MAX_BYTES) continue;
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (!isRecord(parsed)) continue;
      if (Array.isArray(parsed['testResults'])) readVitest(parsed, relative, specs);
      else if (Array.isArray(parsed['suites'])) readPlaywright(parsed, relative, specs);
    } catch (error) {
      // An unreadable report proves nothing; its files stay not_run.
      getLogger().warn({ err: error, file: name }, 'spec_manifest.report_unreadable');
    }
  }
  return specs;
}

export function accountForManifest(
  prepared: PreparedSpecManifest,
  reported: ReadonlyMap<string, Reported>,
): SpecManifestEntry[] {
  return unrunManifest(prepared).map((entry) => {
    if (entry.status !== 'not_run') return entry;
    const row = reported.get(entry.file);
    if (row === undefined || (row.executed === 0 && row.failed === 0)) return entry;
    return { file: entry.file, status: row.failed > 0 ? 'failed' : 'passed' };
  });
}
