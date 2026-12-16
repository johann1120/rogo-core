import { createRequire } from 'node:module';
import path from 'node:path';
import type {
  BrowserReport,
  BrowserSpecExecution,
} from '../../core/domain/browser-verification.js';

export const BROWSER_REPORT_LIMITS = {
  bytes: 32 * 1024 * 1024,
  entries: 100_000,
  summaryBytes: 8 * 1024 * 1024,
  projects: 512,
  patternsPerProject: 256,
  patternChars: 2000,
  pathChars: 4096,
  titleChars: 16_384,
  suiteDepth: 100,
  touchedFiles: 20_000,
} as const;
export interface BrowserParseOptions {
  runId: string;
  run?: { startedAt: number; endedAt: number };
  uncertainty?: string[];
}
export type AvailableBrowserReport = Extract<BrowserReport, { status: 'available' }>;
type Matcher = (
  file: string,
  pattern: string,
  options: { nocase: boolean; dot: boolean },
) => boolean;
const require = createRequire(import.meta.url);
export const browserMatcherPath = require.resolve('minimatch');
const minimatch = require('minimatch') as Matcher;

// A project match pattern written as `/regex/` that did not compile, and why.
export interface InvalidMatchPattern {
  pattern: string;
  message: string;
}

// Self-contained so production can run the exact parser in a heap/time-bounded worker.
// Dependencies are explicit parameters; its serialized function closes over no module state.
export function parseBrowserReportTask(
  input: unknown,
  repositoryRoot: string,
  touchedFiles: string[],
  options: BrowserParseOptions,
  paths: typeof path,
  matchGlob: Matcher,
  limits: typeof BROWSER_REPORT_LIMITS,
  // Filled with each `/regex/` match pattern that did not compile (it falls back to a glob). The
  // task runs in a worker with no logger: the caller logs these (run-logging 7.6).
  invalidPatterns: InvalidMatchPattern[] = [],
): AvailableBrowserReport {
  const attempts = new Set(['passed', 'failed', 'timedOut', 'interrupted', 'skipped']);
  const outcomes = new Set(['expected', 'unexpected', 'flaky', 'skipped']);
  // The worker serializes this function without module closures.
  // eslint-disable-next-line unicorn/consistent-function-scoping
  function requireValue(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(`Invalid browser report: ${message}`);
  }
  function record(value: unknown, label: string): Record<string, unknown> {
    requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), label);
    return value as Record<string, unknown>;
  }
  function array(value: unknown, label: string, maximum: number = limits.entries): unknown[] {
    requireValue(Array.isArray(value) && value.length <= maximum, label);
    return value;
  }
  function text(
    value: unknown,
    label: string,
    empty = false,
    max: number = limits.pathChars,
  ): string {
    requireValue(
      typeof value === 'string' &&
        (empty || value.length > 0) &&
        value.length <= max &&
        !value.includes('\0'),
      label,
    );
    return value;
  }
  function integer(value: unknown, label: string, minimum = 0): number {
    requireValue(
      typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum,
      label,
    );
    return value;
  }
  function readReport(): Record<string, unknown> {
    let raw: string | undefined;
    try {
      raw = typeof input === 'string' ? input : JSON.stringify(input);
    } catch {
      // silent-catch-ok: requireValue(false, …) throws the named 'Invalid browser report'
      requireValue(false, 'report must be finite JSON');
    }
    requireValue(
      typeof raw === 'string' && Buffer.byteLength(raw, 'utf8') <= limits.bytes,
      'report exceeds byte limit',
    );
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      // silent-catch-ok: requireValue(false, …) throws the named 'Invalid browser report'
      requireValue(false, 'report is not JSON');
    }
    return record(decoded, 'configuration missing');
  }
  const report = readReport();
  const config = record(report['config'], 'configuration missing');
  const root = paths.resolve(text(repositoryRoot, 'repository root missing'));
  let entries = 0;
  const spend = (): void => {
    requireValue(++entries <= limits.entries, 'report exceeds entry limit');
  };
  function repositoryPath(absolute: string): string {
    const relative = paths.relative(root, absolute);
    requireValue(
      relative !== '' &&
        relative !== '..' &&
        !relative.startsWith(`..${paths.sep}`) &&
        !paths.isAbsolute(relative),
      'path outside repository',
    );
    return relative.split(paths.sep).join('/');
  }
  function matcher(value: unknown): {
    pattern: string;
    ambiguous: boolean;
    test: (absolute: string) => boolean;
  } {
    const pattern = text(value, 'invalid match pattern', false, limits.patternChars);
    const glob = pattern.startsWith('**/') ? pattern : `**/${pattern}`;
    const asGlob = (absolute: string): boolean =>
      matchGlob(absolute, glob, { nocase: true, dot: true });
    const serialized = /^\/([\s\S]*)\/([a-z]*)$/.exec(pattern);
    if (serialized !== null) {
      let regex: RegExp;
      // Input is length-bounded; the production caller also bounds worker CPU and heap.
      try {
        // eslint-disable-next-line security/detect-non-literal-regexp
        regex = new RegExp(serialized[1] ?? '', serialized[2]);
      } catch (error) {
        invalidPatterns.push({
          pattern,
          message: error instanceof Error ? error.message : String(error),
        });
        return { pattern, ambiguous: false, test: asGlob };
      }
      return {
        pattern,
        ambiguous: true,
        test: (absolute) => {
          regex.lastIndex = 0;
          return regex.test(absolute) || asGlob(absolute);
        },
      };
    }
    return { pattern, ambiguous: false, test: asGlob };
  }
  const reportRoot = text(config['rootDir'], 'root directory missing');
  requireValue(paths.isAbsolute(reportRoot), 'root directory must be absolute');
  repositoryPath(paths.join(reportRoot, '__report_path_check__'));
  const projects = array(config['projects'], 'projects missing', limits.projects).map((value) => {
    const project = record(value, 'invalid project');
    const dir = text(project['testDir'], 'project test directory missing');
    requireValue(paths.isAbsolute(dir), 'project test directory must be absolute');
    repositoryPath(paths.join(dir, '__report_path_check__'));
    return {
      id: text(project['id'], 'project identity missing', true),
      name: text(project['name'], 'project name missing', true),
      dir,
      match: array(
        project['testMatch'],
        'project match patterns missing',
        limits.patternsPerProject,
      ).map((pattern) => matcher(pattern)),
    };
  });
  requireValue(projects.length > 0, 'projects missing');
  requireValue(
    new Set(projects.map((project) => project.id)).size === projects.length,
    'duplicate project identity',
  );
  const byProject = new Map(projects.map((project) => [project.id, project]));
  const stats = record(report['stats'], 'report statistics missing');
  const startedAt = Date.parse(text(stats['startTime'], 'start time missing'));
  requireValue(Number.isFinite(startedAt), 'invalid report start time');
  const duration = stats['duration'];
  requireValue(
    typeof duration === 'number' && Number.isFinite(duration) && duration >= 0,
    'invalid report duration',
  );
  for (const count of [stats['expected'], stats['unexpected'], stats['flaky'], stats['skipped']])
    integer(count, 'invalid outcome count');
  if (options.run !== undefined) {
    const { startedAt: start, endedAt: end } = options.run;
    requireValue(
      Number.isFinite(start) && Number.isFinite(end) && end >= start,
      'invalid run window',
    );
    requireValue(startedAt >= start && startedAt <= end, 'report is outside current run');
  }
  const errors = array(report['errors'], 'global errors missing').map((value) => {
    const error = record(value, 'invalid global error');
    return text(
      error['message'] ?? error['stack'] ?? 'Playwright reported an unspecified global error',
      'invalid global error message',
      false,
      limits.titleChars,
    );
  });
  const files = new Map<string, BrowserSpecExecution>();
  function recordTest(value: unknown, file: string): void {
    spend();
    const test = record(value, 'invalid test outcome');
    const outcome = text(test['status'], 'invalid test outcome');
    const expected = text(test['expectedStatus'], 'invalid expected status');
    requireValue(outcomes.has(outcome), 'invalid test outcome');
    requireValue(attempts.has(expected), 'invalid expected status');
    const project = byProject.get(text(test['projectId'], 'test project id missing', true));
    requireValue(
      project?.name === text(test['projectName'], 'test project name missing', true),
      'test project id/name mismatch',
    );
    const actual = array(test['results'], 'attempt results missing').flatMap((value) => {
      spend();
      const run = record(value, 'invalid attempt status');
      const status = run['status'];
      requireValue(
        status === undefined || (typeof status === 'string' && attempts.has(status)),
        'invalid attempt status',
      );
      const worker = integer(run['workerIndex'], 'invalid worker index', -1);
      integer(run['retry'], 'invalid retry');
      return worker >= 0 && status !== undefined && status !== 'skipped' ? [status] : [];
    });
    const key = `${file}\0${project.id}`;
    const row = files.get(key) ?? {
      file,
      projectId: project.id,
      project: project.name || '(default)',
      executed: 0,
      skipped: 0,
      notRun: 0,
      attempts: { passed: 0, failed: 0, timedOut: 0, interrupted: 0 },
      unexpected: 0,
      flaky: 0,
      expectedFailures: 0,
      partial: false,
    };
    if (actual.length > 0) {
      row.executed += 1;
      for (const status of actual) {
        requireValue(
          status === 'passed' ||
            status === 'failed' ||
            status === 'timedOut' ||
            status === 'interrupted',
          'invalid actual attempt',
        );
        switch (status) {
          case 'passed': {
            row.attempts.passed += 1;
            break;
          }
          case 'failed': {
            row.attempts.failed += 1;
            break;
          }
          case 'timedOut': {
            row.attempts.timedOut += 1;
            break;
          }
          case 'interrupted': {
            row.attempts.interrupted += 1;
            break;
          }
        }
      }
    } else {
      row.notRun += 1;
      if (outcome === 'skipped') row.skipped += 1;
    }
    if (outcome === 'unexpected') row.unexpected += 1;
    if (outcome === 'flaky') row.flaky += 1;
    if (actual.length > 0 && expected === 'failed' && outcome === 'expected')
      row.expectedFailures += 1;
    row.partial = row.executed > 0 && row.notRun > 0;
    files.set(key, row);
  }
  function visit(value: unknown, depth: number, parents: string[]): void {
    spend();
    requireValue(depth < limits.suiteDepth, 'invalid suite');
    const suite = record(value, 'invalid suite');
    const title = text(suite['title'], 'suite title missing', true, limits.titleChars);
    const titles = title === '' ? parents : [...parents, title];
    for (const value of array(suite['specs'], 'invalid specs')) {
      spend();
      const spec = record(value, 'invalid spec');
      const file = repositoryPath(
        paths.resolve(reportRoot, text(spec['file'], 'spec file missing')),
      );
      text(spec['id'], 'spec identity missing');
      const specTitle = text(spec['title'], 'test title missing', true, limits.titleChars);
      text(
        [...titles, specTitle].join(' › '),
        'combined test title too long',
        true,
        limits.titleChars,
      );
      for (const value of array(spec['tests'], 'test results missing')) {
        recordTest(value, file);
      }
    }
    for (const child of array(suite['suites'] ?? [], 'invalid child suites'))
      visit(child, depth + 1, titles);
  }
  for (const suite of array(report['suites'], 'suites missing')) visit(suite, 0, []);
  const touched = [
    ...new Set(
      array(touchedFiles, 'too many touched paths', limits.touchedFiles).map((file) =>
        repositoryPath(paths.resolve(root, text(file, 'invalid touched path'))),
      ),
    ),
  ];
  const touchedNotRunByProject = [];
  for (const file of touched) {
    const absolute = paths.resolve(root, file);
    for (const project of projects) {
      spend();
      const relative = paths.relative(project.dir, absolute);
      if (
        relative === '..' ||
        relative.startsWith(`..${paths.sep}`) ||
        paths.isAbsolute(relative) ||
        !project.match.some((match) => match.test(absolute))
      )
        continue;
      const row = files.get(`${file}\0${project.id}`);
      if (row === undefined || row.executed === 0)
        touchedNotRunByProject.push({
          file,
          projectId: project.id,
          project: project.name || '(default)',
        });
    }
  }
  const executed = new Set(
    [...files.values()].filter((row) => row.executed > 0).map((row) => row.file),
  );
  const result: AvailableBrowserReport = {
    status: 'available',
    runId: options.runId,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: duration,
    errors,
    specs: [...files.values()].toSorted(
      (a, b) => a.file.localeCompare(b.file) || a.projectId.localeCompare(b.projectId),
    ),
    touchedNotRun: [...new Set(touchedNotRunByProject.map((row) => row.file))]
      .filter((file) => !executed.has(file))
      .toSorted((a, b) => a.localeCompare(b)),
    touchedNotRunByProject,
    matchingAmbiguities: projects.flatMap((project) =>
      project.match
        .filter((match) => match.ambiguous)
        .map((match) => ({ projectId: project.id, pattern: match.pattern })),
    ),
    uncertainty: options.uncertainty ?? [],
  };
  requireValue(
    Buffer.byteLength(JSON.stringify(result), 'utf8') <= limits.summaryBytes,
    'summary exceeds byte limit',
  );
  return result;
}

export function parseBrowserReport(
  input: unknown,
  root: string,
  touchedFiles: string[] = [],
  options?: BrowserParseOptions,
): AvailableBrowserReport {
  return parseBrowserReportTask(
    input,
    root,
    touchedFiles,
    options ?? { runId: 'parser' },
    path,
    minimatch,
    BROWSER_REPORT_LIMITS,
  );
}
