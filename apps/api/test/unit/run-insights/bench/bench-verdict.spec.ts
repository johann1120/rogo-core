// A bench run's verdict (post-deploy-bench 2.1-2.3) on recorded reports: each verdict and the rule
// or cause that decided it, the precedence between mixed outcomes, the relative rule's edge cases
// (zero baseline, null median, too few samples, unpriced cost, another seed, no reference), the
// typed failure classes a `cr-test` child reads, and how the reference is chosen and refused.

import type { FailureClass } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type {
  BenchFailure,
  BenchReport,
  CrNumbers,
  SeedProvenance,
} from '../../../../src/run-insights/core/bench/framework/domain.js';
import {
  benchCauseOf,
  dominantCause,
} from '../../../../src/run-insights/core/bench/framework/failure.js';
import type { StoredRun } from '../../../../src/run-insights/core/bench/framework/ports.js';
import {
  chooseReference,
  comparisonKeyOf,
  resolveRun,
} from '../../../../src/run-insights/core/bench/framework/reference.js';
import { verdictOf } from '../../../../src/run-insights/core/bench/framework/verdict.js';
import {
  BENCH_REGISTRY,
  buildDesignReport,
  designNumbersOf,
} from '../../../../src/run-insights/core/bench/registry.js';
import { FULL, RECORDS, recorded, timingOf } from '../../../_helpers/design-bench-cr20.js';

const BUDGETS = BENCH_REGISTRY.resolveBudgets('design', [
  { rule: 'hard.scenarios-completed' },
  { rule: 'hard.depth-matched' },
  { rule: 'hard.seed-accepted' },
  { rule: 'relative.median', metric: 'costUsd', maxIncreasePct: 25 },
  { rule: 'relative.median', metric: 'rejectedSubmits', maxIncreasePct: 50, zeroSlack: 2 },
  { rule: 'relative.median', metric: 'ddClaims', maxIncreasePct: 50, minSamples: 2 },
]);

const base = designNumbersOf({
  scenario: FULL,
  timing: timingOf(recorded.rows),
  records: RECORDS,
  targetSha: 'aaa',
});

function cr(change: Partial<CrNumbers> = {}): CrNumbers {
  return { ...base, ...change };
}

const SEED: SeedProvenance = {
  scenario: FULL.scenario,
  boundary: 'design_triage',
  stamp: 's1',
  capturedAt: '2026-11-01T00:00:00Z',
  capturedFromCr: 7,
  built: false,
  execution: {},
};

function report(
  crs: CrNumbers[],
  failures: BenchFailure[] = [],
  extra: Partial<BenchReport> = {},
): BenchReport {
  return {
    ...buildDesignReport({
      label: 'run',
      date: '2026-11-08',
      runsPerScenario: crs.length,
      scenarios: [FULL],
      crs,
      failures,
    }),
    seeds: [SEED],
    ...extra,
  };
}

function outcomeOf(run: BenchReport, ref: BenchReport, rule: string) {
  return verdictOf(run, { runId: 'r', report: ref }, BUDGETS).outcomes.find(
    (o) => o.rule === rule && o.scenario === FULL.scenario,
  );
}

function of(kind: FailureClass['kind'], source: FailureClass['source'], detail: string) {
  return benchCauseOf({ kind, source, detail });
}

function run(change: Partial<StoredRun>): StoredRun {
  return {
    runId: 'r',
    suite: 'design',
    stack: 'develop',
    label: 'l',
    date: '2026-11-01',
    sha: 'aaaaaaaa1111',
    comparisonKey: 'K',
    verdict: 'green',
    writtenAt: '2026-11-01T00:00:00Z',
    ...change,
  };
}

const REFERENCE = { runId: 'bench-ref', report: report([cr(), cr()]) };

describe('verdictOf — each verdict and what decided it', () => {
  it('green with no reference: the hard rules alone, and the verdict says so', () => {
    const v = verdictOf(report([cr()]), null, BUDGETS);
    expect(v).toMatchObject({ verdict: 'green', decidedBy: 'all-rules', reference: null });
    expect(v.reason).toMatch(/no reference/);
    expect(v.outcomes.filter((o) => o.rule.startsWith('relative.median'))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scenario: null, outcome: 'not_applicable' }),
      ]),
    );
  });

  it('green against a reference, every rule within budget', () => {
    const v = verdictOf(report([cr({ costUsd: base.costUsd * 1.2 })]), REFERENCE, BUDGETS);
    expect(v).toMatchObject({ verdict: 'green', reference: { runId: 'bench-ref' } });
  });

  it('red on a relative rule: the median over the percentage', () => {
    const v = verdictOf(report([cr({ costUsd: base.costUsd * 1.3 })]), REFERENCE, BUDGETS);
    expect(v).toMatchObject({ verdict: 'red', decidedBy: 'rule:relative.median:costUsd' });
    expect(v.reason).toMatch(/more than 25% over the reference/);
  });

  it('red on a hard rule: a run off the expected depth, a seed the judge refused, a regression', () => {
    expect(verdictOf(report([cr({ depthMatched: false })]), null, BUDGETS)).toMatchObject({
      verdict: 'red',
      decidedBy: 'rule:hard.depth-matched',
    });
    const refused: BenchFailure = {
      scenario: FULL.scenario,
      reason: 'judge said no',
      cause: 'seed_refused',
    };
    expect(verdictOf(report([], [refused]), null, BUDGETS)).toMatchObject({
      verdict: 'red',
      decidedBy: 'rule:hard.seed-accepted',
    });
    const broke: BenchFailure = {
      scenario: FULL.scenario,
      reason: 'run 1: FAIL',
      cause: 'regression',
    };
    expect(verdictOf(report([cr()], [broke]), null, BUDGETS)).toMatchObject({
      verdict: 'red',
      decidedBy: 'rule:hard.scenarios-completed',
    });
    // With no hard rule configured, the change's own failure is still red.
    expect(verdictOf(report([cr()], [broke]), null, [])).toMatchObject({
      verdict: 'red',
      decidedBy: 'cause:regression',
    });
  });

  it('skipped on a usage floor or a step this stack cannot run — partial completion is not green', () => {
    const floor: BenchFailure = {
      scenario: FULL.scenario,
      reason: 'run 2: FAIL',
      cause: 'subscription_unavailable',
      step: 'detailed_design',
    };
    const v = verdictOf(report([cr()], [floor]), REFERENCE, BUDGETS);
    expect(v).toMatchObject({ verdict: 'skipped', decidedBy: 'cause:subscription_unavailable' });
    expect(v.reason).toContain('at detailed_design');
    const codex: BenchFailure = {
      scenario: FULL.scenario,
      reason: 'x',
      cause: 'capability_unavailable',
    };
    expect(verdictOf(report([], [codex]), null, BUDGETS).verdict).toBe('skipped');
  });

  it('skipped when the run was stopped from outside — even over a red', () => {
    const superseded: BenchFailure = {
      scenario: '(run)',
      reason: 'at the end: …',
      cause: 'superseded',
    };
    const v = verdictOf(report([cr({ depthMatched: false })], [superseded]), null, BUDGETS);
    expect(v).toMatchObject({ verdict: 'skipped', decidedBy: 'cause:superseded' });
    const cancelled: BenchFailure = { scenario: FULL.scenario, reason: 'x', cause: 'cancelled' };
    expect(verdictOf(report([cr()], [cancelled]), null, BUDGETS).decidedBy).toBe('cause:cancelled');
  });

  it('error on the stack or the config, on an unclassified failure, and when nothing was measured', () => {
    const infra: BenchFailure = { scenario: FULL.scenario, reason: 'x', cause: 'infrastructure' };
    expect(verdictOf(report([cr()], [infra]), null, BUDGETS)).toMatchObject({
      verdict: 'error',
      decidedBy: 'cause:infrastructure',
    });
    const config: BenchFailure = { scenario: FULL.scenario, reason: 'x', cause: 'configuration' };
    expect(verdictOf(report([], [config, infra]), null, BUDGETS).decidedBy).toBe(
      'cause:configuration',
    );
    const plain: BenchFailure = { scenario: FULL.scenario, reason: 'no verdict' };
    expect(verdictOf(report([cr()], [plain]), null, BUDGETS).decidedBy).toBe('cause:unclassified');
    expect(verdictOf(report([]), null, BUDGETS)).toMatchObject({
      verdict: 'error',
      decidedBy: 'nothing-measured',
    });
  });

  it('precedence: a regression in one scenario is red although another hit a usage floor', () => {
    const failures: BenchFailure[] = [
      { scenario: FULL.scenario, reason: 'a', cause: 'subscription_unavailable' },
      { scenario: FULL.scenario, reason: 'b', cause: 'regression' },
    ];
    expect(verdictOf(report([cr()], failures), null, BUDGETS).verdict).toBe('red');
    // ... and red over an infrastructure error too: the regression is a finding either way.
    const mixed: BenchFailure[] = [
      { scenario: FULL.scenario, reason: 'a', cause: 'infrastructure' },
      { scenario: FULL.scenario, reason: 'b', cause: 'regression' },
    ];
    expect(verdictOf(report([cr()], mixed), null, BUDGETS).verdict).toBe('red');
  });
});

describe('relative.median — the edge cases (2.1)', () => {
  it('a zero baseline going positive fails beyond its slack, within it passes', () => {
    const zero = report([cr({ rejectedSubmits: 0 })]);
    expect(
      outcomeOf(report([cr({ rejectedSubmits: 3 })]), zero, 'relative.median:rejectedSubmits'),
    ).toMatchObject({
      outcome: 'fail',
      reason: expect.stringMatching(/zero baseline/) as unknown,
    });
    expect(
      outcomeOf(report([cr({ rejectedSubmits: 2 })]), zero, 'relative.median:rejectedSubmits')
        ?.outcome,
    ).toBe('pass');
  });

  it('a null median (the metric absent from a minimal run) is not applicable', () => {
    const minimal = cr({
      levels: { ...base.levels, detailed_design: { ...base.levels.detailed_design, claims: null } },
    });
    expect(
      outcomeOf(report([minimal, minimal]), REFERENCE.report, 'relative.median:ddClaims'),
    ).toMatchObject({
      outcome: 'not_applicable',
      reason: expect.stringMatching(/absent/) as unknown,
    });
  });

  it('too few samples is not applicable', () => {
    expect(outcomeOf(report([cr()]), REFERENCE.report, 'relative.median:ddClaims')).toMatchObject({
      outcome: 'not_applicable',
      reason: expect.stringMatching(/too few samples/) as unknown,
    });
  });

  it('a cost rule never passes on unknown pricing; an unpriced reference is not applicable', () => {
    const unpriced = report([cr({ unpricedSteps: 2, costUsd: 1 })]);
    expect(outcomeOf(unpriced, REFERENCE.report, 'relative.median:costUsd')).toMatchObject({
      outcome: 'fail',
      reason: expect.stringMatching(/pricing incomplete/) as unknown,
    });
    expect(verdictOf(unpriced, { runId: 'r', report: REFERENCE.report }, BUDGETS).verdict).toBe(
      'red',
    );
    const lenient = BENCH_REGISTRY.resolveBudgets('design', [
      {
        rule: 'relative.median',
        metric: 'costUsd',
        maxIncreasePct: 25,
        unpriced: 'not_applicable',
      },
    ]);
    expect(verdictOf(unpriced, { runId: 'r', report: REFERENCE.report }, lenient).verdict).toBe(
      'green',
    );
    expect(
      outcomeOf(report([cr()]), report([cr({ unpricedSteps: 1 })]), 'relative.median:costUsd')
        ?.outcome,
    ).toBe('not_applicable');
  });

  it('a scenario whose seed is not the reference’s measured another input: not applicable', () => {
    const reseeded = report([cr({ costUsd: 999 })], [], { seeds: [{ ...SEED, stamp: 's2' }] });
    expect(outcomeOf(reseeded, REFERENCE.report, 'relative.median:costUsd')).toMatchObject({
      outcome: 'not_applicable',
      reason: expect.stringMatching(/seed/) as unknown,
    });
  });
});

describe('typed failure causes (2.2)', () => {
  it('a provider’s usage floor is subscription_unavailable; auth is configuration', () => {
    expect(of('infrastructure', 'provider_error', 'exhausted')).toBe('subscription_unavailable');
    expect(of('infrastructure', 'provider_unavailable', 'rate_limited')).toBe(
      'subscription_unavailable',
    );
    expect(of('unknown', 'provider_error', 'auth')).toBe('configuration');
    expect(of('infrastructure', 'provider_error', 'unreachable')).toBe('infrastructure');
  });

  it('the model and the contract are the change’s; delivery, unknown and a cancel are not', () => {
    expect(of('model', 'ceiling', 'max_turns')).toBe('regression');
    expect(of('validation', 'submit_rejected', 'rejected_submits')).toBe('regression');
    expect(of('delivery', 'post_run_delivery', 'delivery')).toBe('infrastructure');
    expect(of('unknown', 'thrown', 'Error')).toBe('infrastructure');
    expect(of('unknown', 'cancelled', 'cancelled')).toBe('cancelled');
  });

  it('the dominant cause of several is the one nearest the outside world', () => {
    expect(dominantCause(['regression', 'subscription_unavailable'])).toBe(
      'subscription_unavailable',
    );
    expect(dominantCause(['regression', 'infrastructure'])).toBe('infrastructure');
    expect(dominantCause([])).toBeNull();
  });
});

describe('the reference (2.3)', () => {
  const RUNS = [
    run({ runId: 'old-green', writtenAt: '2026-11-01T00:00:00Z' }),
    run({
      runId: 'new-green',
      writtenAt: '2026-11-03T00:00:00Z',
      label: 'nightly',
      sha: 'bbbbbbbb2222',
    }),
    run({ runId: 'newer-red', writtenAt: '2026-11-04T00:00:00Z', verdict: 'red' }),
    run({ runId: 'other-key', writtenAt: '2026-11-05T00:00:00Z', comparisonKey: 'J' }),
    run({ runId: 'this-run', writtenAt: '2026-11-06T00:00:00Z' }),
  ];

  it('is the newest earlier green run with the same comparison key, never the run itself', () => {
    expect(chooseReference(RUNS, { key: 'K', runId: 'this-run' })).toMatchObject({
      kind: 'chosen',
      run: { runId: 'new-green' },
    });
    expect(chooseReference(RUNS, { key: 'Z', runId: 'this-run' }).kind).toBe('none');
  });

  it('--reference names one by run id, label or SHA; refused when incompatible or unknown', () => {
    expect(chooseReference(RUNS, { key: 'K', runId: 'x', override: 'old-green' })).toMatchObject({
      kind: 'chosen',
      run: { runId: 'old-green' },
    });
    // A red run of the same key may be named: the override is the operator's choice.
    expect(chooseReference(RUNS, { key: 'K', runId: 'x', override: 'newer-red' }).kind).toBe(
      'chosen',
    );
    expect(resolveRun(RUNS, 'nightly')?.runId).toBe('new-green');
    expect(resolveRun(RUNS, 'bbbbbbb')?.runId).toBe('new-green');
    expect(chooseReference(RUNS, { key: 'K', runId: 'x', override: 'other-key' })).toMatchObject({
      kind: 'refused',
      why: expect.stringMatching(/another suite, config, profile or scenario set/) as unknown,
    });
    expect(chooseReference(RUNS, { key: 'K', runId: 'x', override: 'ghost' }).kind).toBe('refused');
  });

  it('the comparison key: the scenarios’ order does not matter, the profile does', () => {
    const parts = {
      suite: 'design',
      configVersion: 'v',
      profile: { name: 'default', producer: null, reviewer: null, repin: [], agents: {} },
      scenarios: ['a/b', 'c/d'],
    };
    expect(comparisonKeyOf(parts)).toBe(comparisonKeyOf({ ...parts, scenarios: ['c/d', 'a/b'] }));
    expect(comparisonKeyOf(parts)).not.toBe(
      comparisonKeyOf({ ...parts, profile: { ...parts.profile, name: 'gpt' } }),
    );
  });
});
