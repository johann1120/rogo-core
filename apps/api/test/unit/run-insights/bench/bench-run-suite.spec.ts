// One bench run over fake ports (post-deploy-bench 0.2, 1.2, 1.3, 2.3): the reference frozen
// before anything runs, the stack's build checked at the start and at the end, seeds reused or
// built on the run's profile and recorded, typed failures carried into the verdict, every event
// line in order, and the report stored by run id — on a real temp folder for the file store.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  parseSuiteConfig,
  profileNamed,
} from '../../../../src/run-insights/core/bench/framework/config.js';
import {
  type BenchProfile,
  type BenchReport,
  DEFAULT_PROFILE,
  type ObservedIdentity,
} from '../../../../src/run-insights/core/bench/framework/domain.js';
import type {
  BenchReportStore,
  DriveProfile,
  DriveResult,
  SeedResult,
  StoredRun,
} from '../../../../src/run-insights/core/bench/framework/ports.js';
import type { BenchEvent } from '../../../../src/run-insights/core/bench/framework/protocol.js';
import {
  driveProfileOf,
  identityMismatch,
  type RunSuiteOptions,
  runSuite,
} from '../../../../src/run-insights/core/bench/framework/run-suite.js';
import { BENCH_REGISTRY } from '../../../../src/run-insights/core/bench/registry.js';
import {
  assertRunId,
  FileBenchReportStore,
} from '../../../../src/run-insights/infrastructure/data/disk/bench/FileBenchReportStore.js';
import { RECORDS, recorded, timingOf } from '../../../_helpers/design-bench-cr20.js';

const CONFIG = parseSuiteConfig({
  suite: 'design',
  seedBoundary: 'design_triage',
  stopAfter: 'detailed_design',
  wake: ['cr_intake'],
  models: {
    gpt: {
      producer: 'p',
      reviewer: 'r',
      repin: ['solution_architect'],
      agents: { detailed_design: 'd' },
    },
  },
  scenarios: [
    { scenario: 'rogo-mvp-test/invoice-reminders', expectedDepth: 'full' },
    { scenario: 'rogo-mvp-test/readme-status', expectedDepth: 'minimal' },
  ],
  budgets: [
    { rule: 'hard.scenarios-completed' },
    { rule: 'relative.median', metric: 'costUsd', maxIncreasePct: 25 },
  ],
});

class MemoryStore implements BenchReportStore {
  readonly reports = new Map<string, BenchReport>();
  listed = 0;
  constructor(private readonly stored: StoredRun[] = []) {}
  write(report: BenchReport) {
    this.reports.set(report.run?.runId ?? '?', report);
    return Promise.resolve({
      json: `/bench/${report.run?.runId ?? '?'}/report.json`,
      markdown: `/bench/${report.run?.runId ?? '?'}/report.md`,
    });
  }
  read(runId: string) {
    return Promise.resolve(this.reports.get(runId) ?? null);
  }
  list() {
    this.listed += 1;
    return Promise.resolve(this.stored);
  }
}

interface Harness {
  drives: { scenario: string; profile: DriveProfile | null; benchRunId: string }[];
  seedProfiles: (DriveProfile | null)[];
  events: BenchEvent[];
  log: string[];
}

function harness(args: {
  drive?: (scenario: string, n: number) => DriveResult;
  seed?: (scenario: string) => SeedResult;
  identity?: (n: number) => ObservedIdentity;
  store?: MemoryStore;
}) {
  const h: Harness = { drives: [], seedProfiles: [], events: [], log: [] };
  let drives = 0;
  let looks = 0;
  const store = args.store ?? new MemoryStore();
  const deps = {
    registry: BENCH_REGISTRY,
    seeds: {
      ensure(a: { scenario: string; profile: DriveProfile | null }): Promise<SeedResult> {
        h.seedProfiles.push(a.profile);
        return Promise.resolve(
          args.seed?.(a.scenario) ?? {
            kind: 'ready',
            provenance: {
              scenario: a.scenario,
              boundary: 'design_triage',
              stamp: 's',
              capturedAt: '2026-11-01T00:00:00Z',
              capturedFromCr: 3,
              built: false,
              execution: { cr_intake: { agentId: 'a', harness: 'claude_code', model: 'opus' } },
            },
            baseSha: 'base123',
            tipSha: 'tip456',
            targetBranch: 'main',
          },
        );
      },
    },
    driver: {
      drive(a: { scenario: string; profile: DriveProfile | null; benchRunId: string }) {
        h.drives.push(a);
        drives += 1;
        return Promise.resolve(
          args.drive?.(a.scenario, drives) ?? {
            kind: 'stopped' as const,
            crId: `cr-${String(drives)}`,
            crNumber: 20 + drives,
          },
        );
      },
    },
    evidence: {
      read(crId: string) {
        return Promise.resolve({
          timing: { ...timingOf(recorded.rows), crId },
          records: RECORDS,
          baseSha: null,
        });
      },
    },
    identity:
      args.identity === undefined
        ? null
        : {
            observe() {
              looks += 1;
              const seen = args.identity;
              if (seen === undefined) throw new Error('no identity');
              return Promise.resolve(seen(looks));
            },
          },
    store,
    log: (line: string) => h.log.push(line),
    emit: (event: BenchEvent) => h.events.push(event),
  };
  return { h, deps, store };
}

function options(change: Partial<RunSuiteOptions> = {}): RunSuiteOptions {
  return {
    config: CONFIG,
    runId: 'bench-1',
    label: 'nightly',
    date: '2026-11-08',
    runs: 1,
    only: null,
    stack: 'develop',
    sha: null,
    expected: null,
    workingTree: null,
    profile: DEFAULT_PROFILE,
    ...change,
  };
}

const SEEN = (apiSha: string, buildId: string | null = 'b-1'): ObservedIdentity => ({
  at: '2026-11-08T00:00:00Z',
  apiSha,
  buildId,
  ownSha: apiSha,
  workingTree: false,
});

describe('runSuite', () => {
  it('runs every scenario from its seed, measures each CR, judges and stores the report', async () => {
    const { h, deps, store } = harness({ identity: () => SEEN('abcdef1234567890') });
    const { report, paths } = await runSuite(deps, options({ runs: 2 }));
    expect(h.drives.map((d) => d.scenario)).toEqual([
      'rogo-mvp-test/invoice-reminders',
      'rogo-mvp-test/invoice-reminders',
      'rogo-mvp-test/readme-status',
      'rogo-mvp-test/readme-status',
    ]);
    expect(h.drives.every((d) => d.benchRunId === 'bench-1')).toBe(true);
    expect(report.crs.map((cr) => cr.crId)).toEqual(['cr-1', 'cr-2', 'cr-3', 'cr-4']);
    // The CR had no baseSha: the captured seed base stands in, and the log says so.
    expect(report.crs[0]?.input.targetSha).toBe('base123');
    expect(h.log.some((line) => line.includes('uses captured seed base base123'))).toBe(true);
    expect(report.run).toMatchObject({
      runId: 'bench-1',
      suite: 'design',
      stack: 'develop',
      sha: 'abcdef1234567890',
      observed: { start: { buildId: 'b-1' }, end: { buildId: 'b-1' } },
    });
    expect(report.seeds?.map((s) => s.scenario)).toEqual([
      'rogo-mvp-test/invoice-reminders',
      'rogo-mvp-test/readme-status',
    ]);
    expect(report.comparisonKey).toMatch(/^[0-9a-f]{16}$/);
    // readme-status expects minimal; CR-20's records say full: a depth mismatch, but no hard
    // depth rule is configured here, so the verdict stays green (no reference).
    expect(report.verdict).toMatchObject({ verdict: 'green', reference: null });
    expect(store.reports.get('bench-1')).toBe(report);
    expect(paths.json).toBe('/bench/bench-1/report.json');
    expect(h.events.map((e) => e.event)).toEqual(['run', 'report', 'verdict']);
    expect(h.events.at(-1)).toMatchObject({ event: 'verdict', runId: 'bench-1', verdict: 'green' });
  });

  it('freezes the reference before anything runs, and judges against it', async () => {
    const reference = new MemoryStore();
    const first = harness({ store: reference });
    const { report: earlier } = await runSuite(first.deps, options({ runId: 'bench-0' }));
    const store = new MemoryStore([
      {
        runId: 'bench-0',
        suite: 'design',
        stack: 'develop',
        label: 'nightly',
        date: '2026-11-07',
        sha: null,
        comparisonKey: earlier.comparisonKey ?? null,
        verdict: 'green',
        writtenAt: '2026-11-07T00:00:00Z',
      },
    ]);
    store.reports.set('bench-0', earlier);
    const { h, deps } = harness({ store });
    const { report } = await runSuite(deps, options());
    expect(store.listed).toBe(1);
    expect(report.verdict?.reference).toMatchObject({ runId: 'bench-0' });
    expect(h.log[0]).toMatch(/^reference: bench-0/);
  });

  it('refuses an incompatible --reference before any seed or run', async () => {
    const store = new MemoryStore([
      {
        runId: 'gpt-run',
        suite: 'design',
        stack: 'develop',
        label: 'gpt',
        date: '2026-11-07',
        sha: null,
        comparisonKey: 'another',
        verdict: 'green',
        writtenAt: '2026-11-07T00:00:00Z',
      },
    ]);
    const { h, deps } = harness({ store });
    await expect(runSuite(deps, options({ reference: 'gpt-run' }))).rejects.toThrow(
      /another suite/,
    );
    expect(h.drives).toEqual([]);
    expect(h.seedProfiles).toEqual([]);
  });

  it('hands the run’s profile to the seed keeper and to every drive', async () => {
    const gpt: BenchProfile = profileNamed(CONFIG, 'gpt');
    const { h, deps } = harness({});
    const { report } = await runSuite(
      deps,
      options({ profile: gpt, only: 'rogo-mvp-test/readme-status' }),
    );
    const expected = {
      producer: 'p',
      reviewer: 'r',
      repin: ['solution_architect'],
      agents: { detailed_design: 'd' },
    };
    expect(h.seedProfiles).toEqual([expected]);
    expect(h.drives.map((d) => d.profile)).toEqual([expected]);
    expect(report.profile).toEqual(gpt);
    expect(driveProfileOf(DEFAULT_PROFILE)).toBeNull();
  });

  it('carries typed failures from the seed keeper and the driver into the verdict', async () => {
    const { deps } = harness({
      seed: (scenario) =>
        scenario.endsWith('readme-status')
          ? { kind: 'failed', reason: 'judge refused', cause: 'seed_refused' }
          : {
              kind: 'ready',
              provenance: {
                scenario,
                boundary: 'design_triage',
                stamp: 's',
                capturedAt: 'c',
                capturedFromCr: 1,
                built: true,
                execution: {},
              },
              baseSha: 'b',
              tipSha: 't',
              targetBranch: 'main',
            },
      drive: () => ({
        kind: 'failed',
        reason: 'FAIL — usage',
        cause: 'subscription_unavailable',
        step: 'detailed_design',
      }),
    });
    const { report } = await runSuite(deps, options());
    expect(report.failures).toEqual([
      {
        scenario: 'rogo-mvp-test/invoice-reminders',
        reason: 'run 1: FAIL — usage',
        cause: 'subscription_unavailable',
        step: 'detailed_design',
      },
      { scenario: 'rogo-mvp-test/readme-status', reason: 'judge refused', cause: 'seed_refused' },
    ]);
    // The seed refusal is the change's: red beats the usage floor.
    expect(report.verdict).toMatchObject({ verdict: 'red', decidedBy: 'cause:seed_refused' });
  });

  it('a stack no longer serving the expected build: nothing runs at the start, superseded at the end', async () => {
    const expected = { buildId: 'b-1', sha: 'abcdef12', digests: { api: 'sha256:1' } };
    const stale = harness({ identity: () => SEEN('9999999999') });
    const { report: before } = await runSuite(stale.deps, options({ expected }));
    expect(stale.h.drives).toEqual([]);
    expect(before.failures[0]).toMatchObject({
      cause: 'superseded',
      reason: expect.stringMatching(/^at the start: the api runs 9999999999/) as unknown,
    });
    expect(before.verdict).toMatchObject({ verdict: 'skipped', decidedBy: 'cause:superseded' });

    const moved = harness({
      identity: (n) => (n === 1 ? SEEN('abcdef1234') : SEEN('abcdef1234', 'b-2')),
    });
    const { report: after } = await runSuite(moved.deps, options({ expected }));
    expect(moved.h.drives.length).toBe(2);
    expect(after.failures.at(-1)).toMatchObject({
      cause: 'superseded',
      reason: 'at the end: the stack runs build b-2, not b-1',
    });
    expect(after.run?.expected).toEqual(expected);
  });

  it('identityMismatch: a short SHA matches its commit; an unknown side never mismatches', () => {
    const expected = { buildId: null, sha: 'abc1234', digests: {} };
    expect(identityMismatch(expected, SEEN('abc1234def'))).toBeNull();
    expect(identityMismatch(expected, { ...SEEN('abc1234def'), ownSha: 'fff' })).toMatch(
      /this process runs fff/,
    );
    expect(identityMismatch(null, SEEN('x'))).toBeNull();
    expect(identityMismatch(expected, null)).toBeNull();
  });
});

describe('FileBenchReportStore (1.3)', () => {
  let root = '';
  afterEach(async () => {
    if (root !== '') await rm(root, { recursive: true, force: true });
  });

  it('writes <root>/<run-id>/report.{json,md}, reads it back and lists it newest first', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'rogo-bench-store-'));
    const store = new FileBenchReportStore(root);
    const { deps } = harness({});
    const { report } = await runSuite({ ...deps, store }, options({ runId: 'bench-a' }));
    // The temp folder is this spec's own.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    expect(await readFile(path.join(root, 'bench-a', 'report.md'), 'utf8')).toContain(
      '# Design bench — nightly',
    );
    expect(await store.read('bench-a')).toEqual(structuredClone(report));
    expect(await store.read('bench-none')).toBeNull();
    // A folder with no report (a run still going) is not listed.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await mkdir(path.join(root, 'bench-b'));
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    await writeFile(path.join(root, 'stray.txt'), 'x');
    expect(await store.list()).toEqual([
      expect.objectContaining({
        runId: 'bench-a',
        label: 'nightly',
        suite: 'design',
        verdict: 'green',
        comparisonKey: report.comparisonKey,
      }),
    ]);
  });

  it('an empty or missing root lists nothing; a run id that is not a folder name is refused', async () => {
    expect(
      await new FileBenchReportStore(path.join(tmpdir(), 'rogo-bench-missing-x')).list(),
    ).toEqual([]);
    expect(() => assertRunId('../etc')).toThrow(/not \[A-Za-z0-9._-\]/);
    expect(() => assertRunId('a/b')).toThrow();
    expect(assertRunId('bench-20261108T101010-0a1b')).toBe('bench-20261108T101010-0a1b');
  });
});

describe('deployment smoke result', () => {
  const sample = {
    scenario: 'sample-repo/cr-smoke',
    crId: 'cr-1',
    landed: 'abc1234',
    elapsedMs: 10,
    errors: [],
  };
  it('reports the landed change alongside the existing scenarios', async () => {
    const { deps, h } = harness({});
    const { report, markdown } = await runSuite(
      { ...deps, smoke: () => Promise.resolve(sample) },
      options(),
    );
    expect(report.smoke).toEqual(sample);
    expect(markdown).toContain('abc1234');
    expect(h.drives.length).toBeGreaterThan(0);
  });
  it('makes cleanup failure red and stops before the other scenarios', async () => {
    const { deps, h } = harness({});
    const { report } = await runSuite(
      { ...deps, smoke: () => Promise.resolve({ ...sample, errors: ['cleanup failed'] }) },
      options(),
    );
    expect(report.verdict?.verdict).toBe('red');
    expect(h.drives).toHaveLength(0);
    expect(report.failures[0]?.reason).toBe('cleanup failed');
  });
  it('does not run the sample for a superseded build', async () => {
    const { deps } = harness({ identity: () => SEEN('abcdef1234') });
    let started = false;
    await runSuite(
      {
        ...deps,
        smoke: () => {
          started = true;
          return Promise.resolve(sample);
        },
      },
      options({ expected: { buildId: 'b-1', sha: '6543210', digests: {} } }),
    );
    expect(started).toBe(false);
  });
});
