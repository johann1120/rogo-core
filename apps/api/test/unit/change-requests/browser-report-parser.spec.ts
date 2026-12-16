/* eslint-disable security/detect-non-literal-fs-filename -- captured test fixtures. */
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  BROWSER_REPORT_LIMITS,
  parseBrowserReport,
} from '../../../src/change-requests/infrastructure/git/browser-report-parser.js';

function at<T>(values: readonly T[]): T {
  const value = values[0];
  if (value === undefined) throw new Error('Missing fixture element');
  return value;
}

interface Attempt {
  status?: string;
  workerIndex: number;
  retry: number;
}
interface TestCase {
  projectId: string;
  projectName: string;
  expectedStatus: string;
  status: string;
  results: Attempt[];
}
interface Spec {
  id: string;
  title: string;
  file: string;
  tests: TestCase[];
}
interface Suite {
  title: string;
  specs: Spec[];
  suites?: Suite[];
}
function spec(file: string, status = 'passed', outcome = 'expected'): Spec {
  return {
    id: file,
    title: `case ${file}`,
    file,
    tests: [
      {
        projectId: 'chromium',
        projectName: 'chromium',
        expectedStatus: 'passed',
        status: outcome,
        results: [{ status, workerIndex: status === 'skipped' ? -1 : 0, retry: 0 }],
      },
    ],
  };
}
function report(specs: Spec[]) {
  return {
    config: {
      rootDir: '/repo/web/tests',
      projects: [
        {
          id: 'chromium',
          name: 'chromium',
          testDir: '/repo/web/tests',
          testMatch: ['**/*.spec.ts'],
        },
      ],
    },
    errors: [] as { message: string }[],
    stats: {
      startTime: '2026-10-23T12:00:00.000Z',
      duration: 1,
      expected: 0,
      unexpected: 0,
      flaky: 0,
      skipped: 0,
    },
    suites: [{ title: 'file', specs: [], suites: [{ title: 'describe', specs }] }] as Suite[],
  };
}

describe('actual Playwright JSON browser evidence', () => {
  it('normalizes nested files and names touched flow omissions', () => {
    const parsed = parseBrowserReport(report([spec('smoke.spec.ts')]), '/repo', [
      'web/tests/watch.flow.spec.ts',
      'web/tests/smoke.spec.ts',
      'web/app.ts',
    ]);
    expect(parsed.specs[0]?.file).toBe('web/tests/smoke.spec.ts');
    expect(parsed.touchedNotRun).toEqual(['web/tests/watch.flow.spec.ts']);
  });
  it('skipped and discovery-only tests establish no execution', () => {
    const discovered = spec('list.spec.ts');
    at(discovered.tests).results = [];
    const parsed = parseBrowserReport(
      report([spec('skip.spec.ts', 'skipped', 'skipped'), discovered]),
      '/repo',
      ['web/tests/skip.spec.ts', 'web/tests/list.spec.ts'],
    );
    expect(parsed.specs.map((row) => row.executed)).toEqual([0, 0]);
    expect(parsed.touchedNotRun).toEqual(['web/tests/list.spec.ts', 'web/tests/skip.spec.ts']);
  });
  it('retains partial, failed, timed-out and interrupted attempts', () => {
    const partial = spec('partial.spec.ts', 'failed', 'unexpected');
    partial.tests.push(...spec('unused', 'skipped', 'skipped').tests);
    at(partial.tests).results.push(
      { status: 'timedOut', workerIndex: 0, retry: 1 },
      { status: 'interrupted', workerIndex: 0, retry: 2 },
    );
    expect(parseBrowserReport(report([partial]), '/repo').specs[0]).toMatchObject({
      executed: 1,
      skipped: 1,
      partial: true,
      unexpected: 1,
      attempts: { passed: 0, failed: 1, timedOut: 1, interrupted: 1 },
    });
  });
  it('retains flaky retries and expected failures', () => {
    const flaky = spec('flaky.spec.ts', 'failed', 'flaky');
    at(flaky.tests).results.push({ status: 'passed', workerIndex: 0, retry: 1 });
    const expected = spec('expected.spec.ts', 'failed');
    at(expected.tests).expectedStatus = 'failed';
    const rows = parseBrowserReport(report([flaky, expected]), '/repo').specs;
    expect(rows.find((row) => row.file.endsWith('flaky.spec.ts'))).toMatchObject({
      flaky: 1,
      attempts: { passed: 1, failed: 1 },
    });
    expect(rows.find((row) => row.file.endsWith('expected.spec.ts'))?.expectedFailures).toBe(1);
  });
  it('refuses foreign roots and escaping spec paths', () => {
    const foreign = report([]);
    foreign.config.rootDir = '/other/tests';
    expect(() => parseBrowserReport(foreign, '/repo')).toThrow(/outside repository/);
    expect(() => parseBrowserReport(report([spec('../../../other.spec.ts')]), '/repo')).toThrow(
      /outside repository/,
    );
  });
  it('refuses missing configuration, malformed tests and unknown attempt states', () => {
    expect(() => parseBrowserReport({}, '/repo')).toThrow(/configuration/);
    expect(() => parseBrowserReport(report([{ file: 'x.spec.ts' } as Spec]), '/repo')).toThrow(
      /spec identity|test title|test results/,
    );
    expect(() => parseBrowserReport(report([spec('x.spec.ts', 'invented')]), '/repo')).toThrow(
      /attempt status/,
    );
  });
  it('parses a captured actual report with 22 executed cases in seven files', async () => {
    const raw = await readFile(
      new URL('../../fixtures/browser-reports/actual-22-tests.json', import.meta.url),
      'utf8',
    );
    const parsed = parseBrowserReport(raw, '/repo');
    expect(parsed.specs).toHaveLength(7);
    expect(parsed.specs.reduce((sum, row) => sum + row.executed, 0)).toBe(22);
  });
  it('accepts the exact empty identity of a default unnamed project', () => {
    const unnamed = spec('unnamed.spec.ts');
    Object.assign(at(unnamed.tests), { projectId: '', projectName: '' });
    const input = report([unnamed]);
    Object.assign(at(input.config.projects), { id: '', name: '' });
    expect(parseBrowserReport(input, '/repo').specs[0]).toMatchObject({
      projectId: '',
      project: '(default)',
    });
  });
  it('matches regex, nested bare glob, hidden, case-insensitive and extglob paths', () => {
    for (const [pattern, file] of [
      [String.raw`/^\/repo\/web\/tests\/.*\.spec\.ts$/`, 'web/tests/a.spec.ts'],
      ['a.spec.ts', 'web/tests/nested/a.spec.ts'],
      ['**/*.spec.ts', 'web/tests/.hidden.spec.ts'],
      ['**/*.spec.ts', 'web/tests/A.SPEC.TS'],
      ['**/*.@(spec|test).?(c|m)[jt]s?(x)', 'web/tests/new.test.cts'],
    ] as const) {
      const input = report([]);
      at(input.config.projects).testMatch = [pattern];
      expect(parseBrowserReport(input, '/repo', [file]).touchedNotRun).toEqual([file]);
    }
  });
  it('refuses mismatched project identities, duplicate IDs and unknown expected status', () => {
    const mismatch = spec('a.spec.ts');
    at(mismatch.tests).projectName = 'webkit';
    expect(() => parseBrowserReport(report([mismatch]), '/repo')).toThrow(/id\/name mismatch/);
    const duplicate = report([]);
    duplicate.config.projects.push({ ...at(duplicate.config.projects) });
    expect(() => parseBrowserReport(duplicate, '/repo')).toThrow(/duplicate project/);
    const unknown = spec('a.spec.ts');
    at(unknown.tests).expectedStatus = 'invented';
    expect(() => parseBrowserReport(report([unknown]), '/repo')).toThrow(/expected status/);
  });
  it('retains per-project omissions even when another project executed the file', () => {
    const partial = spec('partial.spec.ts');
    partial.tests.push(
      {
        ...at(spec('unused', 'skipped', 'skipped').tests),
        projectId: 'webkit',
        projectName: 'webkit',
      },
      at(spec('unused', 'skipped', 'skipped').tests),
    );
    const input = report([partial]);
    input.config.projects.push({
      id: 'webkit',
      name: 'webkit',
      testDir: '/repo/web/tests',
      testMatch: ['**/*.spec.ts'],
    });
    const parsed = parseBrowserReport(input, '/repo', ['web/tests/partial.spec.ts']);
    expect(parsed.specs.find((row) => row.projectId === 'chromium')).toMatchObject({
      partial: true,
      executed: 1,
      notRun: 1,
    });
    expect(parsed.touchedNotRun).toEqual([]);
    expect(parsed.touchedNotRunByProject).toEqual([
      { file: 'web/tests/partial.spec.ts', projectId: 'webkit', project: 'webkit' },
    ]);
  });
  it('synthetic early failure and unfinished attempts establish no execution', () => {
    const early = spec('before-worker.spec.ts', 'failed', 'unexpected');
    at(at(early.tests).results).workerIndex = -1;
    const unfinished = spec('unfinished.spec.ts');
    delete at(at(unfinished.tests).results).status;
    const parsed = parseBrowserReport(report([early, unfinished]), '/repo', [
      'web/tests/before-worker.spec.ts',
      'web/tests/unfinished.spec.ts',
    ]);
    expect(parsed.specs.every((row) => row.executed === 0)).toBe(true);
    expect(parsed.touchedNotRun).toEqual([
      'web/tests/before-worker.spec.ts',
      'web/tests/unfinished.spec.ts',
    ]);
    expect(parsed.specs[0]?.unexpected).toBe(1);
  });
  it('captured worker startup failure with unnamed project proves zero executions', async () => {
    const raw = await readFile(
      new URL('../../fixtures/browser-reports/worker-exit.json', import.meta.url),
      'utf8',
    );
    const parsed = parseBrowserReport(raw, '/repo', ['worker-exit.spec.cjs']);
    expect(parsed.specs).toHaveLength(1);
    expect(parsed.specs[0]).toMatchObject({ executed: 0, unexpected: 1 });
    expect(parsed.touchedNotRun).toEqual(['worker-exit.spec.cjs']);
  });
  it('refuses stale, oversized, excessive-path, long-pattern and deep reports', () => {
    expect(() =>
      parseBrowserReport(report([]), '/repo', [], {
        runId: 'run',
        run: {
          startedAt: Date.parse('2026-10-23T13:00:00Z'),
          endedAt: Date.parse('2026-10-23T13:00:01Z'),
        },
      }),
    ).toThrow(/outside current run/);
    expect(() => parseBrowserReport(' '.repeat(BROWSER_REPORT_LIMITS.bytes + 1), '/repo')).toThrow(
      /byte limit/,
    );
    expect(() =>
      parseBrowserReport(
        report([]),
        '/repo',
        Array.from({ length: BROWSER_REPORT_LIMITS.touchedFiles + 1 }, () => 'web/tests/a.spec.ts'),
      ),
    ).toThrow(/too many touched/);
    const long = report([]);
    at(long.config.projects).testMatch = ['x'.repeat(BROWSER_REPORT_LIMITS.patternChars + 1)];
    expect(() => parseBrowserReport(long, '/repo')).toThrow(/match pattern/);
    const deep = report([]);
    let suite = at(deep.suites);
    for (let i = 0; i < BROWSER_REPORT_LIMITS.suiteDepth; i++) {
      suite.suites = [{ title: 'nested', specs: [] }];
      suite = at(suite.suites);
    }
    expect(() => parseBrowserReport(deep, '/repo')).toThrow(/invalid suite/);
  });
  it('retains global errors and never infers that unlisted tests ran', () => {
    const input = report([]);
    input.errors = [{ message: 'Global setup failed.' }];
    const parsed = parseBrowserReport(input, '/repo', ['web/tests/a.spec.ts']);
    expect(parsed.errors).toEqual(['Global setup failed.']);
    expect(parsed.touchedNotRun).toEqual(['web/tests/a.spec.ts']);
  });
  it('bounds retained errors, projects, patterns and per-project matching work', () => {
    const errors = report([]);
    errors.errors = Array.from({ length: 513 }, () => ({
      message: 'x'.repeat(BROWSER_REPORT_LIMITS.titleChars),
    }));
    expect(() => parseBrowserReport(errors, '/repo')).toThrow(/summary exceeds byte limit/);
    const projects = report([]);
    projects.config.projects = Array.from({ length: BROWSER_REPORT_LIMITS.projects + 1 }, () =>
      at(projects.config.projects),
    );
    expect(() => parseBrowserReport(projects, '/repo')).toThrow(/projects missing/);
    const patterns = report([]);
    at(patterns.config.projects).testMatch = Array.from(
      { length: BROWSER_REPORT_LIMITS.patternsPerProject + 1 },
      () => '**/*.spec.ts',
    );
    expect(() => parseBrowserReport(patterns, '/repo')).toThrow(/match patterns/);
    const combinations = report([]);
    combinations.config.projects = Array.from({ length: 501 }, (_, i) => ({
      ...at(combinations.config.projects),
      id: String(i),
      testMatch: ['no-match'],
    }));
    expect(() =>
      parseBrowserReport(
        combinations,
        '/repo',
        Array.from({ length: 200 }, (_, i) => `web/tests/${String(i)}.spec.ts`),
      ),
    ).toThrow(/entry limit/);
  });
  it('discloses serialized pattern ambiguity and conservatively retains every possible touched spec', () => {
    const absolute = report([]);
    at(absolute.config.projects).testMatch = ['/repo/web/tests/test'];
    expect(parseBrowserReport(absolute, '/repo', ['web/tests/test']).touchedNotRun).toEqual([
      'web/tests/test',
    ]);
    const ambiguous = report([]);
    at(ambiguous.config.projects).testMatch = ['/repo/web/tests/i'];
    const parsed = parseBrowserReport(ambiguous, '/repo', [
      'web/tests/i',
      'web/tests/another.spec.ts',
    ]);
    expect(parsed.touchedNotRun).toEqual(['web/tests/another.spec.ts', 'web/tests/i']);
    expect(parsed.matchingAmbiguities).toEqual([
      { projectId: 'chromium', pattern: '/repo/web/tests/i' },
    ]);
  });
});
