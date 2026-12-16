// The planning bench (plan-review-on-the-shared-doer-reviewer-base 0.6, 7.1) over fakes: the
// planner level's numbers (rounds, rejected submits on each side, plan-review verdicts, hand-off
// refusals read off the records' typed failures — unavailable evidence never counted as zero), the
// `hard.no-handoff-refusal` rule, a failed drive measured as a partial run before its cleanup and
// summed apart from the completed runs, the relative rule on a deliberately failing baseline, and
// the explicit reference: `--reference <run-id>` the budgets are applied against, none picked by
// itself.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  TimingReport,
  TimingRow,
} from '../../../../src/change-requests/core/timing/timing-report.js';
import { parseSuiteConfig } from '../../../../src/run-insights/core/bench/framework/config.js';
import {
  type BenchRecord,
  type BenchReport,
  type CrNumbers,
  DEFAULT_PROFILE,
  type RecordFailure,
} from '../../../../src/run-insights/core/bench/framework/domain.js';
import type {
  BenchReportStore,
  DriveResult,
  MeasureInput,
  StoredRun,
} from '../../../../src/run-insights/core/bench/framework/ports.js';
import { chooseReference } from '../../../../src/run-insights/core/bench/framework/reference.js';
import { renderReport } from '../../../../src/run-insights/core/bench/framework/render.js';
import {
  type RunSuiteOptions,
  runSuite,
} from '../../../../src/run-insights/core/bench/framework/run-suite.js';
import { buildSuiteReport } from '../../../../src/run-insights/core/bench/framework/summary.js';
import { verdictOf } from '../../../../src/run-insights/core/bench/framework/verdict.js';
import { planningPlanMeasurer } from '../../../../src/run-insights/core/bench/measurers/planning-plan.js';
import {
  BENCH_REGISTRY,
  BUDGET_RULES,
  SUITES,
} from '../../../../src/run-insights/core/bench/registry.js';
import { PLANNING_VIEW } from '../../../../src/run-insights/core/bench/suites/planning.js';

const LEDGERLY = { scenario: 'rogo-mvp-test/ledgerly-payments', expectedDepth: 'full' };
const README = { scenario: 'rogo-mvp-test/readme-status', expectedDepth: 'minimal' };

const REFUSAL_MESSAGE =
  'Design correction unavailable: exact delivery obligation ledger is malformed or has changed';

function row(
  activityType: string,
  change: { cycle?: number; rejected?: number; usd?: number | null; seeded?: boolean; at?: number },
): TimingRow {
  const at = change.at ?? 0;
  return {
    activityType,
    phase: null,
    cycle: change.cycle ?? 1,
    status: 'success',
    seeded: change.seeded ?? false,
    attemptNumber: 1,
    startedAt: new Date(Date.UTC(2026, 10, 8, 10, at)),
    completedAt: new Date(Date.UTC(2026, 10, 8, 10, at + 5)),
    wallMs: 300_000,
    agentMs: null,
    turns: 3,
    submits: (change.rejected ?? 0) + 1,
    rejected: change.rejected ?? 0,
    rejection: null,
    submitAttempts: null,
    followUps: 0,
    upstreamRetries: 0,
    followUpChecks: [],
    tokensInput: 1000,
    tokensOutput: 100,
    cost: { usd: change.usd === undefined ? 0.5 : change.usd },
  } as unknown as TimingRow;
}

function timingOf(rows: TimingRow[], crNumber = 60): TimingReport {
  return { crNumber, crId: `cr-${String(crNumber)}`, rows } as unknown as TimingReport;
}

function rec(
  activityType: string,
  createdAt: string,
  payload: unknown,
  change: { status?: string; failure?: RecordFailure | null; outputData?: unknown } = {},
): BenchRecord {
  return {
    activityType,
    status: change.status ?? 'success',
    createdAt,
    outputData: change.outputData ?? { payload },
    failure: change.failure === undefined ? null : change.failure,
  };
}

const TRIAGE = rec('design_triage', '2026-11-08T09:00:00Z', { depth: 'full' });
const PLANNER = rec('release_planner', '2026-11-08T10:00:00Z', { phases: [{}, {}, {}] });
const REVISE = rec('plan_review_l2', '2026-11-08T10:05:00Z', { verdict: 'revise', comments: [] });
const PLANNER_2 = rec('release_planner', '2026-11-08T10:10:00Z', { phases: [{}, {}] });
const APPROVE = rec('plan_review_l2', '2026-11-08T10:15:00Z', { verdict: 'approve', comments: [] });

const PLAN_ROWS = [
  row('solution_architect', { at: 0, usd: 1 }),
  row('release_planner', { at: 10, rejected: 2 }),
  row('plan_review_l2', { at: 15, cycle: 1, rejected: 1 }),
  row('release_planner', { at: 20, cycle: 2 }),
  row('plan_review_l2', { at: 25, cycle: 2 }),
  // A seeded row is the seed's: never this run's.
  row('release_planner', { at: 0, seeded: true, rejected: 9, usd: 9 }),
];

function input(records: BenchRecord[], rows: TimingRow[] = PLAN_ROWS, crNumber = 60): MeasureInput {
  return { scenario: LEDGERLY, timing: timingOf(rows, crNumber), records, targetSha: 'abc' };
}

const thrownRefusal: RecordFailure = {
  failureClass: { kind: 'unknown', source: 'thrown', detail: 'DesignCorrectionRefusedError' },
  errorMessage: REFUSAL_MESSAGE,
  errorNames: ['DesignCorrectionRefusedError'],
};

describe('planning.plan', () => {
  it('the planner level: cost, rounds, each side’s rejected submits, verdicts, phases — seeded rows excluded', () => {
    const { planning } = planningPlanMeasurer.measure(
      input([TRIAGE, PLANNER, REVISE, PLANNER_2, APPROVE]),
    );
    expect(planning).toEqual({
      wallMs: 20 * 60_000,
      costUsd: 2,
      tokensIn: 4000,
      tokensOut: 400,
      unpricedSteps: 0,
      rounds: 2,
      plannerRejectedSubmits: 2,
      reviewerRejectedSubmits: 1,
      verdicts: { approve: 1, revise: 1 },
      lastVerdict: 'approve',
      phases: 2,
      handoffRefusals: 0,
      handoffEvidence: 'read',
      refusals: [],
    });
  });

  it('a refused hand-off is read off the typed failure, the cause chain’s names or the parked flag', () => {
    const byClass = rec('plan_review_l2', '2026-11-08T10:05:00Z', null, {
      status: 'failed',
      failure: thrownRefusal,
      outputData: null,
    });
    const byName = rec('plan_review_l3', '2026-11-08T10:06:00Z', null, {
      status: 'failed',
      failure: {
        failureClass: null,
        errorMessage: 'wrapped',
        errorNames: ['ActivityFailure', 'DesignCorrectionRefusedError'],
      },
      outputData: null,
    });
    const parked = rec('plan_review_l1', '2026-11-08T10:07:00Z', null, {
      status: 'blocked',
      outputData: { designCorrectionUnavailable: true },
    });
    const { planning } = planningPlanMeasurer.measure(input([PLANNER, byClass, byName, parked]));
    expect(planning.handoffRefusals).toBe(3);
    expect(planning.refusals).toEqual([
      `plan_review_l2: ${REFUSAL_MESSAGE}`,
      'plan_review_l3: wrapped',
      'plan_review_l1: design correction unavailable',
    ]);
  });

  it('a message alone is never a refusal: the text is not read', () => {
    const failed = rec('plan_review_l2', '2026-11-08T10:05:00Z', null, {
      status: 'failed',
      failure: {
        failureClass: { kind: 'model', source: 'ceiling', detail: 'max_turns' },
        errorMessage: REFUSAL_MESSAGE,
        errorNames: [],
      },
    });
    expect(planningPlanMeasurer.measure(input([PLANNER, failed])).planning).toMatchObject({
      handoffRefusals: 0,
      handoffEvidence: 'read',
    });
  });

  it('unavailable evidence is null, never zero: records read without failures, or no plan review at all', () => {
    // A record read without its failure: the field absent, not null.
    const unread: BenchRecord = {
      activityType: APPROVE.activityType,
      status: APPROVE.status,
      createdAt: APPROVE.createdAt,
      outputData: APPROVE.outputData,
    };
    expect(planningPlanMeasurer.measure(input([PLANNER, unread])).planning).toMatchObject({
      handoffRefusals: null,
      handoffEvidence: 'not_read',
    });
    expect(planningPlanMeasurer.measure(input([TRIAGE, PLANNER])).planning).toMatchObject({
      handoffRefusals: null,
      handoffEvidence: 'not_exercised',
    });
  });

  it('an unpriced planning row is counted, and its cost read as zero', () => {
    const rows = [row('release_planner', { usd: null }), row('plan_review_l2', {})];
    expect(planningPlanMeasurer.measure(input([PLANNER, APPROVE], rows)).planning).toMatchObject({
      costUsd: 0.5,
      unpricedSteps: 1,
    });
  });
});

// ── numbers, reports and rules ───────────────────────────────────────────────

function planOf(cr: CrNumbers) {
  if (cr.planning === undefined)
    throw new Error(`CR-${String(cr.crNumber)} has no planning numbers`);
  return cr.planning;
}

function numbers(records: BenchRecord[], change: Partial<CrNumbers> = {}, rows = PLAN_ROWS) {
  return { ...BENCH_REGISTRY.numbersOf('planning', input(records, rows)), ...change };
}

const COMPLETED = numbers([TRIAGE, PLANNER, REVISE, PLANNER_2, APPROVE]);
const REFUSED = numbers(
  [
    TRIAGE,
    PLANNER,
    rec('plan_review_l2', '2026-11-08T10:05:00Z', null, {
      status: 'failed',
      failure: thrownRefusal,
    }),
  ],
  { completed: false, endedAt: 'plan_review_l2' },
  [
    row('solution_architect', { usd: 1 }),
    row('release_planner', {}),
    row('plan_review_l2', { usd: 0.1 }),
  ],
);

function report(
  crs: CrNumbers[],
  label = 'x',
  failures: BenchReport['failures'] = [],
): BenchReport {
  return buildSuiteReport(SUITES.planning.summaryMetrics, {
    label,
    date: '2026-11-08',
    runsPerScenario: 1,
    scenarios: [LEDGERLY],
    crs,
    failures,
  });
}

describe('hard.no-handoff-refusal', () => {
  const rule = BUDGET_RULES['hard.no-handoff-refusal'];
  const judge = (r: BenchReport) => rule.evaluate({ report: r, reference: null, params: {} });

  it('passes when every measured run read no refusal', () => {
    expect(judge(report([COMPLETED]))).toEqual([
      {
        rule: 'hard.no-handoff-refusal',
        scenario: LEDGERLY.scenario,
        outcome: 'pass',
        reason: 'no hand-off refused in 1 run(s)',
      },
    ]);
  });

  it('fails on a refusal, a partial run’s included, naming it', () => {
    const [outcome] = judge(report([COMPLETED, REFUSED]));
    expect(outcome?.outcome).toBe('fail');
    expect(outcome?.reason).toContain('exact delivery obligation ledger is malformed');
  });

  it('fails when the evidence is unavailable or nothing was measured: never counted as zero', () => {
    const unread = {
      ...COMPLETED,
      planning: {
        ...planOf(COMPLETED),
        handoffRefusals: null,
        handoffEvidence: 'not_read' as const,
      },
    };
    expect(judge(report([unread]))[0]).toMatchObject({
      outcome: 'fail',
      reason: expect.stringMatching(
        /evidence unavailable, never counted as zero: CR-60 not_read/,
      ) as unknown,
    });
    const designOnly = { ...COMPLETED };
    delete designOnly.planning;
    expect(judge(report([designOnly]))[0]?.outcome).toBe('fail');
    expect(judge(report([]))[0]).toMatchObject({
      outcome: 'fail',
      reason: 'no run of it was measured: no evidence of its hand-offs',
    });
  });
});

describe('a partial run is summed apart', () => {
  it('the medians are the completed runs’; the partial ones have their own summary', () => {
    const summary = report([COMPLETED, REFUSED]).scenarios[0];
    expect(summary?.runs).toBe(1);
    const cost = summary?.metrics.find((m) => m.name === 'planCostUsd')?.spread;
    expect(cost).toMatchObject({ median: 2, n: 1 });
    expect(summary?.partial).toMatchObject({
      runs: 1,
      depthMismatched: 0,
      endedAt: ['plan_review_l2'],
    });
    expect(summary?.partial?.metrics.find((m) => m.name === 'planCostUsd')?.spread).toMatchObject({
      median: 0.6,
      n: 1,
    });
  });

  it('a report without a partial run carries no partial summary', () => {
    expect(report([COMPLETED]).scenarios[0]).not.toHaveProperty('partial');
  });

  it('renders the partial table and flags the run; the planning detail on every run line', () => {
    const markdown = renderReport(PLANNING_VIEW, report([COMPLETED, REFUSED]));
    expect(markdown).toContain('## Partial runs');
    expect(markdown).toContain('| rogo-mvp-test/ledgerly-payments (full) | 1/1 | plan_review_l2 |');
    expect(markdown).toContain('— **failed at plan_review_l2: partial, summed apart**');
    expect(markdown).toContain('plan 2 round(s), approve 1 · revise 1, $2');
    expect(markdown).toContain('1 hand-off refusal(s)');
  });
});

describe('relative.median on a failing baseline', () => {
  const rule = BUDGET_RULES['relative.median'];
  const judge = (current: BenchReport, reference: BenchReport, metric = 'planRounds') =>
    rule.evaluate({
      report: current,
      reference,
      params: { metric, maxIncreasePct: 50, zeroSlack: 1 },
    })[0];
  const before = report([REFUSED], 'before');

  it('completed work is never compared with a reference’s early failure', () => {
    expect(judge(report([COMPLETED], 'after'), before)).toMatchObject({
      outcome: 'not_applicable',
      reason: expect.stringMatching(
        /reference's runs failed \(partial, ended at plan_review_l2\): an early failure is never compared as completed work/,
      ) as unknown,
    });
    expect(judge(before, report([COMPLETED]))).toMatchObject({
      outcome: 'not_applicable',
      reason: expect.stringMatching(/this run's runs failed/) as unknown,
    });
  });

  it('partial runs on both sides that ended at the same step are compared, and say so', () => {
    expect(judge(report([REFUSED], 'after'), before)).toMatchObject({
      outcome: 'pass',
      reason: expect.stringMatching(
        /^partial runs, both ended at plan_review_l2: planRounds 1 vs 1/,
      ) as unknown,
    });
    const elsewhere = { ...REFUSED, endedAt: 'release_planner' };
    expect(judge(report([elsewhere], 'after'), before)).toMatchObject({
      outcome: 'not_applicable',
      reason: expect.stringMatching(/ended at other steps/) as unknown,
    });
  });

  it('completed on both sides: judged as ever', () => {
    const more = { ...COMPLETED, planning: { ...planOf(COMPLETED), rounds: 4 } };
    expect(judge(report([more]), report([COMPLETED]))).toMatchObject({
      outcome: 'fail',
      reason: expect.stringMatching(/planRounds 4 vs 2: more than 50%/) as unknown,
    });
  });

  it('a planning cost metric never passes on an unpriced planning step', () => {
    const unpriced = { ...COMPLETED, planning: { ...planOf(COMPLETED), unpricedSteps: 1 } };
    expect(judge(report([unpriced]), report([COMPLETED]), 'planCostUsd')).toMatchObject({
      outcome: 'fail',
      reason: expect.stringMatching(/pricing incomplete: 1 unpriced/) as unknown,
    });
  });
});

// ── the run: failed drives measured, the explicit reference ──────────────────

const CONFIG = parseSuiteConfig({
  suite: 'planning',
  seedBoundary: 'design_triage',
  stopAfter: 'plan_review',
  wake: ['cr_intake'],
  reference: 'explicit',
  scenarios: [LEDGERLY, README],
  budgets: [
    { rule: 'hard.scenarios-completed' },
    { rule: 'hard.no-handoff-refusal' },
    { rule: 'relative.median', metric: 'totalCostUsd', maxIncreasePct: 25 },
    { rule: 'relative.median', metric: 'planRounds', maxIncreasePct: 50, zeroSlack: 1 },
  ],
});

class MemoryStore implements BenchReportStore {
  readonly reports = new Map<string, BenchReport>();
  readonly runs: StoredRun[] = [];
  write(r: BenchReport) {
    const runId = r.run?.runId ?? '?';
    this.reports.set(runId, r);
    this.runs.push({
      runId,
      suite: r.run?.suite ?? null,
      stack: r.run?.stack ?? null,
      label: r.label,
      date: r.date,
      sha: null,
      comparisonKey: r.comparisonKey ?? null,
      verdict: r.verdict?.verdict ?? null,
      writtenAt: `2026-11-08T00:00:0${String(this.runs.length)}Z`,
    });
    return Promise.resolve({
      json: `/bench/${runId}/report.json`,
      markdown: `/bench/${runId}/report.md`,
    });
  }
  read(runId: string) {
    return Promise.resolve(this.reports.get(runId) ?? null);
  }
  list() {
    return Promise.resolve([...this.runs]);
  }
}

const REFUSED_RECORDS = [
  TRIAGE,
  PLANNER,
  rec('plan_review_l2', '2026-11-08T10:05:00Z', null, { status: 'failed', failure: thrownRefusal }),
];
const REFUSED_ROWS = [row('release_planner', {}), row('plan_review_l2', { usd: 0.1 })];

const sink: string[] = [];

function harness(args: {
  drive: (n: number) => DriveResult;
  store: MemoryStore;
  refused?: boolean;
}) {
  const calls: string[] = [];
  let drives = 0;
  const deps = {
    registry: BENCH_REGISTRY,
    seeds: {
      ensure(a: { scenario: string }) {
        return Promise.resolve({
          kind: 'ready' as const,
          provenance: {
            scenario: a.scenario,
            boundary: 'design_triage',
            stamp: 's',
            capturedAt: '2026-11-01T00:00:00Z',
            capturedFromCr: 3,
            built: false,
            execution: {},
          },
          baseSha: 'base',
          tipSha: 'tip',
          targetBranch: 'main',
        });
      },
    },
    driver: {
      drive() {
        drives += 1;
        calls.push(`drive ${String(drives)}`);
        return Promise.resolve(args.drive(drives));
      },
      cleanup(crId: string) {
        calls.push(`cleanup ${crId}`);
        return Promise.resolve();
      },
    },
    evidence: {
      read(crId: string) {
        calls.push(`read ${crId}`);
        const refused = args.refused === true;
        return Promise.resolve({
          timing: { ...timingOf(refused ? REFUSED_ROWS : PLAN_ROWS), crId },
          records: refused ? REFUSED_RECORDS : [TRIAGE, PLANNER, REVISE, PLANNER_2, APPROVE],
          baseSha: 'base',
        });
      },
    },
    identity: null,
    store: args.store,
    log: (line: string) => {
      sink.push(line);
    },
    emit: (event: unknown) => {
      sink.push(JSON.stringify(event));
    },
  };
  return { deps, calls };
}

function options(change: Partial<RunSuiteOptions> = {}): RunSuiteOptions {
  return {
    config: CONFIG,
    runId: 'bench-before',
    label: 'before',
    date: '2026-11-08',
    runs: 1,
    only: LEDGERLY.scenario,
    stack: 'local',
    sha: null,
    expected: null,
    workingTree: null,
    profile: DEFAULT_PROFILE,
    ...change,
  };
}

const failedAtPlanReview = (n: number): DriveResult => ({
  kind: 'failed',
  reason: 'FAIL — blocked at plan review',
  cause: 'regression',
  step: 'plan_review_l2',
  crId: `cr-${String(n)}`,
});
const stopped = (n: number): DriveResult => ({
  kind: 'stopped',
  crId: `cr-${String(n)}`,
  crNumber: 70 + n,
});

describe('runSuite measures a failed drive', () => {
  it('a failed drive with a CR: measured before its cleanup, kept as a partial run beside its failure', async () => {
    const store = new MemoryStore();
    const { deps, calls } = harness({ drive: failedAtPlanReview, store, refused: true });
    const { report: before } = await runSuite(deps, options());
    expect(calls).toEqual(['drive 1', 'read cr-1', 'cleanup cr-1']);
    expect(
      sink.some((line) => line.includes('failed at plan_review_l2; measured as a partial run')),
    ).toBe(true);
    expect(before.failures).toEqual([
      {
        scenario: LEDGERLY.scenario,
        reason: 'run 1: FAIL — blocked at plan review',
        cause: 'regression',
        step: 'plan_review_l2',
      },
    ]);
    expect(before.crs).toHaveLength(1);
    expect(before.crs[0]).toMatchObject({ completed: false, endedAt: 'plan_review_l2' });
    expect(before.crs[0]?.planning?.handoffRefusals).toBe(1);
    expect(before.scenarios[0]?.runs).toBe(0);
    expect(before.scenarios[0]?.partial?.runs).toBe(1);
    // The failure keeps its verdict; the refusal rule names it.
    expect(before.verdict).toMatchObject({ verdict: 'red' });
    expect(before.verdict?.outcomes).toContainEqual(
      expect.objectContaining({ rule: 'hard.no-handoff-refusal', outcome: 'fail' }),
    );
  });

  it('a failed drive with no CR is a failure alone: nothing read, nothing cleaned up', async () => {
    const store = new MemoryStore();
    const { deps, calls } = harness({
      drive: () => ({ kind: 'failed', reason: 'no verdict', cause: 'infrastructure' }),
      store,
    });
    const { report: r } = await runSuite(deps, options());
    expect(calls).toEqual(['drive 1']);
    expect(r.crs).toEqual([]);
    // No run measured is no evidence of its hand-offs: the rule fails, never reads zero refusals.
    expect(r.verdict).toMatchObject({ verdict: 'red', decidedBy: 'rule:hard.no-handoff-refusal' });
    expect(r.failures[0]).toMatchObject({ cause: 'infrastructure' });
  });

  it('a deliberately failing baseline: `after` is judged against it by run id, never as equal completed work', async () => {
    const store = new MemoryStore();
    await runSuite(harness({ drive: failedAtPlanReview, store, refused: true }).deps, options());
    expect(store.runs[0]).toMatchObject({ runId: 'bench-before', verdict: 'red' });

    const { report: after } = await runSuite(
      harness({ drive: stopped, store }).deps,
      options({ runId: 'bench-after', label: 'after', reference: 'bench-before' }),
    );
    expect(after.verdict?.reference).toEqual({
      runId: 'bench-before',
      label: 'before',
      date: '2026-11-08',
    });
    const relative =
      after.verdict?.outcomes.filter((o) => o.rule.startsWith('relative.median')) ?? [];
    expect(relative.map((o) => o.outcome)).toEqual(['not_applicable', 'not_applicable']);
    expect(relative[0]?.reason).toMatch(/never compared as completed work/);
    expect(after.verdict).toMatchObject({ verdict: 'green' });

    // A second failing run against it: the partial runs are compared like for like.
    const { report: again } = await runSuite(
      harness({ drive: failedAtPlanReview, store, refused: true }).deps,
      options({ runId: 'bench-again', label: 'again', reference: 'bench-before' }),
    );
    const compared =
      again.verdict?.outcomes.filter((o) => o.rule.startsWith('relative.median')) ?? [];
    expect(compared.map((o) => o.outcome)).toEqual(['pass', 'pass']);
    expect(compared[0]?.reason).toMatch(/^partial runs, both ended at plan_review_l2/);
  });
});

const earlier = (verdict: StoredRun['verdict'], key: string): StoredRun => ({
  runId: 'bench-before',
  suite: 'planning',
  stack: 'local',
  label: 'before',
  date: '2026-11-08',
  sha: 'abcdef1234567',
  comparisonKey: key,
  verdict,
  writtenAt: '2026-11-08T00:00:00Z',
});

describe('the explicit reference (7.1)', () => {
  it('picks none by itself, even with a green run of the same key', () => {
    expect(
      chooseReference([earlier('green', 'k')], { key: 'k', runId: 'now', policy: 'explicit' }),
    ).toEqual({
      kind: 'none',
      why: 'this suite picks no reference by itself: name one with --reference <run-id>',
    });
    // The design suite's default still picks the newest green.
    expect(chooseReference([earlier('green', 'k')], { key: 'k', runId: 'now' }).kind).toBe(
      'chosen',
    );
  });

  it('takes a run id, whatever its verdict; a label or SHA is refused, naming the run id', () => {
    expect(
      chooseReference([earlier('red', 'k')], {
        key: 'k',
        runId: 'now',
        policy: 'explicit',
        override: 'bench-before',
      }),
    ).toMatchObject({ kind: 'chosen', run: { runId: 'bench-before' } });
    expect(
      chooseReference([earlier('red', 'k')], {
        key: 'k',
        runId: 'now',
        policy: 'explicit',
        override: 'before',
      }),
    ).toEqual({
      kind: 'refused',
      why: '--reference before is no stored run id: this suite is judged against a run named by its exact id (it is not a run id; did you mean run bench-before?)',
    });
    expect(
      chooseReference([earlier('red', 'other')], {
        key: 'k',
        runId: 'now',
        policy: 'explicit',
        override: 'bench-before',
      }).kind,
    ).toBe('refused');
  });

  it('a run with no --reference applies no relative rule; the verdict says so', async () => {
    const store = new MemoryStore();
    await runSuite(
      harness({ drive: stopped, store }).deps,
      options({ runId: 'bench-green', label: 'g' }),
    );
    const { report: r } = await runSuite(
      harness({ drive: stopped, store }).deps,
      options({ runId: 'bench-next', label: 'n' }),
    );
    expect(store.runs[0]?.verdict).toBe('green');
    expect(r.verdict).toMatchObject({ verdict: 'green', reference: null });
    expect(r.verdict?.reason).toMatch(/no reference/);
  });

  it('a named reference’s budgets are applied: a regression against it is red', async () => {
    const store = new MemoryStore();
    await runSuite(harness({ drive: stopped, store }).deps, options());
    const before = store.reports.get('bench-before');
    if (before === undefined) throw new Error('no before');
    const worse: BenchReport = {
      ...before,
      crs: before.crs.map((c) => ({ ...c, planning: { ...planOf(c), rounds: 5 } })),
    };
    const rebuilt: BenchReport = {
      ...worse,
      ...report(worse.crs, 'after'),
      seeds: before.seeds ?? [],
    };
    const budgets = BENCH_REGISTRY.resolveBudgets('planning', CONFIG.budgets);
    expect(verdictOf(rebuilt, { runId: 'bench-before', report: before }, budgets)).toMatchObject({
      verdict: 'red',
      decidedBy: 'rule:relative.median:planRounds',
    });
  });
});

describe('the planning suite’s config (plan-bench.json)', () => {
  const file = path.join(import.meta.dirname, '../../../../scripts/plan-bench.json');
  // The bench's own config, by its fixed path.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const config = parseSuiteConfig(JSON.parse(readFileSync(file, 'utf8')));

  it('is the planning suite, seeded at the triage, stopped after Plan review, its reference explicit', () => {
    expect(config).toMatchObject({
      suite: 'planning',
      seedBoundary: 'design_triage',
      stopAfter: 'plan_review',
      reference: 'explicit',
    });
    expect(config.scenarios).toEqual([
      { scenario: 'rogo-mvp-test/ledgerly-payments', expectedDepth: 'full' },
      { scenario: 'rogo-mvp-test/invoice-reminders', expectedDepth: 'full' },
      { scenario: 'rogo-mvp-test/readme-status', expectedDepth: 'minimal' },
      { scenario: 'rogo-mvp-test/new-area-proposed', expectedDepth: 'minimal' },
    ]);
  });

  it('its budgets resolve: both hard rules, relative medians on cost and rounds', () => {
    const budgets = BENCH_REGISTRY.resolveBudgets(config.suite, config.budgets);
    expect(budgets.filter((b) => b.rule.kind === 'hard').map((b) => b.rule.id)).toEqual([
      'hard.scenarios-completed',
      'hard.no-handoff-refusal',
    ]);
    expect(
      budgets.filter((b) => b.rule.kind === 'relative').map((b) => b.params['metric']),
    ).toEqual(['totalCostUsd', 'planCostUsd', 'planRounds']);
  });

  it('the design suite’s config keeps the newest-green reference', () => {
    const design = path.join(import.meta.dirname, '../../../../scripts/design-bench.json');
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    expect(parseSuiteConfig(JSON.parse(readFileSync(design, 'utf8'))).reference).toBe(
      'newest-green',
    );
  });
});
