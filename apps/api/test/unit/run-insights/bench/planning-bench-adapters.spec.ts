// The planning bench's CLI-side pieces (plan-review-on-the-shared-doer-reviewer-base 0.6, 7.1):
// `--suite` and its config, the `cr-test` arguments of a run with no stop point, the boundary a CR
// passes, the driver that follows a CR to Plan review and stops its child there, a failed drive's
// cleanup, a record's failure as the evidence reads it, and `DEPLOY_SHA`'s commit-or-nothing.

import { describe, expect, it } from 'vitest';
import {
  benchArgsRefusal,
  parseDesignBenchArgs,
  SUITE_CONFIGS,
  suiteOf,
} from '../../../../scripts/design-bench/args.js';
import { boundaryState, type CrProgress } from '../../../../scripts/design-bench/boundary.js';
import type { CrTestFollow } from '../../../../scripts/design-bench/cr-test-child.js';
import { CR_TEST_STOP_POINTS, driveArgs } from '../../../../scripts/design-bench/cr-test-child.js';
import { CrTestDriver, type CrWatch } from '../../../../scripts/design-bench/drivers.js';
import { failureOf, ownShaOf } from '../../../../scripts/design-bench/stack.js';
import type { WorkflowStepRow } from '../../../../src/change-requests/core/domain/workflow.js';
import { parseStepTable } from '../../../../src/change-requests/core/pipeline/parse-step.js';
import { CR_STEPS } from '../../../../src/change-requests/core/pipeline/step-tables.js';
import { benchLine } from '../../../../src/run-insights/core/bench/framework/protocol.js';
import { BENCH_REGISTRY } from '../../../../src/run-insights/core/bench/registry.js';

const PLAN = {
  scenario: 'rogo-mvp-test/ledgerly-payments',
  from: 'design_triage',
  stopAfter: 'plan_review',
  profile: null,
  benchRunId: 'bench-1',
};

describe('--suite', () => {
  it('names the design suite by default, the planning suite by name; every config’s suite is registered', () => {
    expect(suiteOf(parseDesignBenchArgs(['--label', 'x']).values)).toEqual({
      suite: 'design',
      configFile: 'design-bench.json',
    });
    expect(suiteOf(parseDesignBenchArgs(['--suite', 'planning', '--label', 'x']).values)).toEqual({
      suite: 'planning',
      configFile: 'plan-bench.json',
    });
    for (const suite of Object.keys(SUITE_CONFIGS)) {
      expect(BENCH_REGISTRY.suiteIds()).toContain(suite);
    }
  });

  it('an unknown suite is refused before anything runs, for a run and for --compare', () => {
    const run = parseDesignBenchArgs(['--suite', 'nope', '--label', 'x']);
    expect(benchArgsRefusal(run.values, run.positionals)).toBe(
      '--suite takes design or planning, not nope',
    );
    const compare = parseDesignBenchArgs(['--suite', 'nope', '--compare', 'a', 'b']);
    expect(benchArgsRefusal(compare.values, compare.positionals)).toMatch(/--suite takes/);
    const ok = parseDesignBenchArgs([
      '--',
      '--suite',
      'planning',
      '--label',
      'before',
      '--reference',
      'bench-1',
    ]);
    expect(benchArgsRefusal(ok.values, ok.positionals)).toBeNull();
    expect(ok.values.reference).toBe('bench-1');
  });
});

describe('a run with no stop point', () => {
  it('passes no --stop-after for a boundary cr-test has no stop for; the design stop unchanged', () => {
    expect(CR_TEST_STOP_POINTS.has('plan_review')).toBe(false);
    expect(driveArgs(PLAN)).toEqual([
      '--scenario',
      'rogo-mvp-test/ledgerly-payments',
      '--from',
      'design_triage',
      '--bench-run',
      'bench-1',
    ]);
    expect(driveArgs({ ...PLAN, stopAfter: 'detailed_design' })).toContain('--stop-after');
  });
});

// The CR table as a seeded run at `design_triage` has it: everything after the triage.
const SLICED: WorkflowStepRow[] = parseStepTable(CR_STEPS, (at) => `step-${String(at)}`).filter(
  (step) => step.stepIndex > 1,
);

function progress(status: string, recordTypes: string[] = []): CrProgress {
  return { status, steps: SLICED, recordTypes };
}

describe('boundaryState', () => {
  it('before while the plan is being made or reviewed; passed once the CR is past Plan review', () => {
    expect(boundaryState(progress('design'), 'plan_review')).toEqual({ state: 'before' });
    expect(boundaryState(progress('planning', ['release_planner']), 'plan_review').state).toBe(
      'before',
    );
    expect(
      boundaryState(progress('plan_review', ['release_planner', 'plan_review_l2']), 'plan_review')
        .state,
    ).toBe('before');
    // Blocked inside the gate: its records say where it is, not past it.
    expect(boundaryState(progress('blocked', ['plan_review_l2']), 'plan_review').state).toBe(
      'before',
    );
    expect(boundaryState(progress('implementation'), 'plan_review')).toEqual({ state: 'passed' });
    expect(boundaryState(progress('completed'), 'plan_review')).toEqual({ state: 'passed' });
  });

  it('a CR that ended without passing it has ended; a name that is no boundary is unknown', () => {
    expect(boundaryState(progress('cancelled'), 'plan_review')).toEqual({ state: 'ended' });
    expect(boundaryState(progress('failed'), 'plan_review')).toEqual({ state: 'ended' });
    expect(boundaryState({ ...progress('design'), steps: [] }, 'plan_review').state).toBe('before');
    expect(boundaryState(progress('design'), 'nope')).toMatchObject({ state: 'unknown' });
  });
});

// A cr-test child that announces its CR, then waits until it is stopped (SIGTERM) or says its
// verdict once the watch has been asked `polls` times.
function followedChild(args: {
  verdict?: Record<string, unknown>;
  announce?: boolean;
  calls?: string[][];
}) {
  return async (argv: string[], follow?: CrTestFollow) => {
    args.calls?.push(argv);
    const cr = benchLine({
      event: 'cr',
      runId: 'bench-1',
      scenario: PLAN.scenario,
      crId: 'cr-9',
      crNumber: 90,
    });
    if (args.announce !== false) follow?.onLine?.(cr);
    if (args.verdict !== undefined) {
      // Give the follower a look first.
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { code: 1, output: `${cr}\n${JSON.stringify(args.verdict, null, 2)}\n` };
    }
    await new Promise<void>((resolve) => {
      if (follow?.stop?.aborted === true) resolve();
      follow?.stop?.addEventListener(
        'abort',
        () => {
          resolve();
        },
        { once: true },
      );
    });
    return { code: 143, output: `${cr}\n` };
  };
}

function watch(statuses: string[], log: string[] = []): CrWatch & { cancelled: string[] } {
  let at = 0;
  const cancelled: string[] = [];
  return {
    cancelled,
    progress(crId) {
      const status = statuses.at(Math.min(at, statuses.length - 1)) ?? 'design';
      at += 1;
      log.push(`progress ${crId} ${status}`);
      return Promise.resolve(progress(status));
    },
    cancel(crId) {
      cancelled.push(crId);
      return Promise.resolve();
    },
  };
}

const quick = {
  pollMs: 1,
  wait: () => new Promise<void>((resolve) => setImmediate(resolve)),
};

describe('CrTestDriver to a boundary', () => {
  it('follows the CR it announced, stops the child once it passed Plan review, cancels it: a stopped run', async () => {
    const crs = watch(['design', 'planning', 'plan_review', 'implementation']);
    const calls: string[][] = [];
    const driver = new CrTestDriver(followedChild({ calls }), crs, quick);
    expect(await driver.drive(PLAN)).toEqual({ kind: 'stopped', crId: 'cr-9', crNumber: 90 });
    expect(crs.cancelled).toEqual(['cr-9']);
    expect(calls[0]).not.toContain('--stop-after');
  });

  it('a child that fails on its own (blocked at Plan review) is a typed failure with its CR; not cancelled here', async () => {
    const crs = watch(['plan_review']);
    const driver = new CrTestDriver(
      followedChild({
        verdict: {
          verdict: 'FAIL',
          reason: 'blocked',
          cause: 'regression',
          step: 'plan_review_l2',
          crId: 'cr-9',
        },
      }),
      crs,
      quick,
    );
    expect(await driver.drive(PLAN)).toEqual({
      kind: 'failed',
      reason: 'FAIL — blocked',
      cause: 'regression',
      step: 'plan_review_l2',
      crId: 'cr-9',
    });
    expect(crs.cancelled).toEqual([]);
    // Its cleanup, once the run measured it, cancels it.
    await driver.cleanup('cr-9');
    expect(crs.cancelled).toEqual(['cr-9']);
  });

  it('a stop that is no boundary of the CR’s definition is configuration; the CR is cancelled', async () => {
    const crs = watch(['design']);
    const driver = new CrTestDriver(followedChild({}), crs, quick);
    expect(await driver.drive({ ...PLAN, stopAfter: 'nope' })).toMatchObject({
      kind: 'failed',
      cause: 'configuration',
      crId: 'cr-9',
    });
    expect(crs.cancelled).toEqual(['cr-9']);
  });

  it('no CR watch: refused as configuration before any child runs', async () => {
    const calls: string[][] = [];
    const driver = new CrTestDriver(followedChild({ calls }));
    expect(await driver.drive(PLAN)).toMatchObject({ kind: 'failed', cause: 'configuration' });
    expect(calls).toEqual([]);
  });

  it('a progress read that fails is retried, never the end of the follow', async () => {
    let reads = 0;
    const crs: CrWatch & { cancelled: string[] } = {
      cancelled: [],
      progress() {
        reads += 1;
        return reads === 1
          ? Promise.reject(new Error('ECONNRESET'))
          : Promise.resolve(progress('implementation'));
      },
      cancel(crId) {
        this.cancelled.push(crId);
        return Promise.resolve();
      },
    };
    const log: string[] = [];
    const driver = new CrTestDriver(followedChild({}), crs, {
      ...quick,
      log: (line) => log.push(line),
    });
    expect(await driver.drive(PLAN)).toMatchObject({ kind: 'stopped' });
    expect(log.some((line) => line.includes('progress not read (transient?)'))).toBe(true);
  });
});

describe('the evidence a record carries', () => {
  it('failureOf: the typed class and the cause chain’s names; null when the row says nothing', () => {
    expect(
      failureOf({
        errorMessage: 'Design correction unavailable: x',
        failureClass: { kind: 'unknown', source: 'thrown', detail: 'DesignCorrectionRefusedError' },
        errorDetail: [{ name: 'DesignCorrectionRefusedError', message: 'x' }, { name: 1 }],
      }),
    ).toEqual({
      failureClass: { kind: 'unknown', source: 'thrown', detail: 'DesignCorrectionRefusedError' },
      errorMessage: 'Design correction unavailable: x',
      errorNames: ['DesignCorrectionRefusedError'],
    });
    expect(failureOf({ errorMessage: null, failureClass: null, errorDetail: null })).toBeNull();
    expect(
      failureOf({ errorMessage: 'm', failureClass: { kind: 'x' }, errorDetail: null }),
    ).toEqual({ failureClass: null, errorMessage: 'm', errorNames: [] });
  });

  it('ownShaOf: a commit SHA, or nothing — `dev` and `unknown` name no commit', () => {
    expect(ownShaOf({ DEPLOY_SHA: 'dev' })).toBeNull();
    expect(ownShaOf({ DEPLOY_SHA: 'unknown' })).toBeNull();
    expect(ownShaOf({})).toBeNull();
    expect(ownShaOf({ DEPLOY_SHA: '16b12522' })).toBe('16b12522');
    expect(ownShaOf({ DEPLOY_SHA: '16b125226747c20615bbde8ed85e65a0cdb5e1db' })).toBe(
      '16b125226747c20615bbde8ed85e65a0cdb5e1db',
    );
  });
});
