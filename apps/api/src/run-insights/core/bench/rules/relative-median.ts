// The relative budget rule (post-deploy-bench 2.1): one summary metric's median, per scenario, may
// rise at most `maxIncreasePct` percent over the reference report's. One config entry per metric:
//
//   { "rule": "relative.median", "metric": "costUsd", "maxIncreasePct": 25 }
//
// Parameters: `metric` (a summary metric's name), `maxIncreasePct` (≥ 0), `zeroSlack` (≥ 0, default
// 0: how far a metric whose reference median is 0 may rise — no percentage of zero is a budget),
// `minSamples` (≥ 1, default 1: runs that must have the number on both sides) and, for a cost
// metric, `unpriced` (`fail`, the default, or `not_applicable`).
//
// The edge cases, each an outcome with its reason, never a silent pass:
//   no reference                          → not_applicable, once for the run (the verdict says so)
//   scenario not in the reference         → not_applicable
//   its seed is not the reference's       → not_applicable (another input)
//   a median null on either side          → not_applicable (the metric is absent: a `minimal` run
//                                           has no detailed design)
//   fewer than `minSamples` runs          → not_applicable
//   a cost metric on a run with unpriced  → `unpriced` (fail by default): a cost rule never passes
//     steps                                 on unknown pricing; an unpriced reference → not_applicable
//   reference median 0                    → fail when the median is above `zeroSlack`, else pass
//   otherwise                             → fail when median > reference × (1 + pct/100)
//
// Completed and partial runs (plan-review-on-the-shared-doer-reviewer-base 0.6): the medians are
// the completed runs' (`ScenarioSummary.metrics`). A failed drive measured as far as it got is in
// `ScenarioSummary.partial` and never stands in for completed work:
//   completed runs on both sides          → judged on them, as above
//   completed on one side, partial only   → not_applicable (an early failure is not the same work)
//     on the other
//   partial only on both sides, ended at  → judged on the partial runs, the reason says so
//     the same step(s)
//   partial only on both, ended elsewhere → not_applicable

import type { BenchReport, CrNumbers, RuleOutcome, ScenarioSummary } from '../framework/domain.js';
import type { BudgetRule } from '../framework/ports.js';
import { isCompleted, spreadNamed } from '../framework/summary.js';

const RULE = 'relative.median';
// The metrics whose numbers are money: summed with an unpriced step counted as zero. `costUsd`
// and every `<what>CostUsd` (the planning suite's `planCostUsd`, `totalCostUsd`).
function isCostMetric(metric: string): boolean {
  return metric === 'costUsd' || metric.endsWith('CostUsd');
}

interface Params {
  metric: string;
  maxIncreasePct: number;
  zeroSlack: number;
  minSamples: number;
  unpriced: 'fail' | 'not_applicable';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function refused(error: string): { error: string } {
  return { error };
}

function paramsOf(raw: Readonly<Record<string, unknown>>): { params: Params } | { error: string } {
  const { metric, maxIncreasePct, zeroSlack = 0, minSamples = 1, unpriced = 'fail' } = raw;
  if (typeof metric !== 'string' || metric === '')
    return refused('needs `metric`, a summary metric name');
  if (!isNumber(maxIncreasePct) || maxIncreasePct < 0) return refused('needs `maxIncreasePct` ≥ 0');
  if (!isNumber(zeroSlack) || zeroSlack < 0) return refused('`zeroSlack` is a number ≥ 0');
  if (!Number.isInteger(minSamples) || (minSamples as number) < 1) {
    return refused('`minSamples` is an integer ≥ 1');
  }
  if (unpriced !== 'fail' && unpriced !== 'not_applicable') {
    return refused('`unpriced` is fail or not_applicable');
  }
  return {
    params: { metric, maxIncreasePct, zeroSlack, minSamples: minSamples as number, unpriced },
  };
}

function num(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

type Samples = 'completed' | 'partial';

// The unpriced steps of the runs a comparison read: every measured step's, the planner's too.
function unpricedOf(report: BenchReport, scenario: string, samples: Samples): number {
  return report.crs
    .filter(
      (cr: CrNumbers) =>
        cr.scenario === scenario &&
        cr.depthMatched &&
        isCompleted(cr) === (samples === 'completed'),
    )
    .reduce((sum, cr) => sum + (cr.unpricedSteps ?? 0) + (cr.planning?.unpricedSteps ?? 0), 0);
}

function completedRuns(summary: ScenarioSummary | undefined): number {
  return summary === undefined ? 0 : summary.runs - summary.depthMismatched;
}

function partialRuns(summary: ScenarioSummary | undefined): number {
  const partial = summary?.partial;
  return partial === undefined ? 0 : partial.runs - partial.depthMismatched;
}

/**
 * Which runs a scenario's comparison reads: the completed ones when both sides have them, the
 * partial ones when neither has a completed run and both ended at the same step(s); else why the
 * two are not the same work. Null: neither side has a run of either kind (the metric's own reason
 * then says so).
 */
function samplesFor(
  own: ScenarioSummary | undefined,
  theirs: ScenarioSummary,
): { samples: Samples } | { na: string } | null {
  const mine = { done: completedRuns(own), partial: partialRuns(own) };
  const ref = { done: completedRuns(theirs), partial: partialRuns(theirs) };
  if (mine.done > 0 && ref.done > 0) return { samples: 'completed' };
  if (mine.done === 0 && ref.done === 0 && mine.partial > 0 && ref.partial > 0) {
    const a = own?.partial?.endedAt.join(', ') ?? '';
    const b = theirs.partial?.endedAt.join(', ') ?? '';
    return a === b
      ? { samples: 'partial' }
      : { na: `partial runs on both sides ended at other steps (${a} vs ${b}): not the same work` };
  }
  if (mine.done > 0 && ref.partial > 0) {
    return {
      na: `the reference's runs failed (partial, ended at ${theirs.partial?.endedAt.join(', ') ?? '?'}): an early failure is never compared as completed work`,
    };
  }
  if (ref.done > 0 && mine.partial > 0) {
    return {
      na: `this run's runs failed (partial, ended at ${own?.partial?.endedAt.join(', ') ?? '?'}): an early failure is never compared as completed work`,
    };
  }
  return null;
}

function seedOf(report: BenchReport, scenario: string): string | undefined {
  const seed = report.seeds?.find((s) => s.scenario === scenario);
  return seed === undefined ? undefined : `${seed.stamp}@${seed.capturedAt}`;
}

function na(reason: string): { outcome: 'not_applicable'; reason: string } {
  return { outcome: 'not_applicable', reason };
}

// A cost metric is never judged on unknown pricing: this run's unpriced steps answer `unpriced`
// (fail by default), the reference's not_applicable. Null: priced, or not a cost metric.
function pricingOutcome(
  params: Params,
  report: BenchReport,
  reference: BenchReport,
  scenario: string,
  samples: Samples,
): Omit<RuleOutcome, 'rule' | 'scenario'> | null {
  if (!isCostMetric(params.metric)) return null;
  const unpriced = unpricedOf(report, scenario, samples);
  if (unpriced > 0) {
    return {
      outcome: params.unpriced,
      reason: `pricing incomplete: ${String(unpriced)} unpriced step(s) — a cost rule never passes on unknown pricing`,
    };
  }
  return unpricedOf(reference, scenario, samples) > 0
    ? na('the reference’s pricing is incomplete')
    : null;
}

function judge(
  params: Params,
  report: BenchReport,
  reference: BenchReport,
  scenario: string,
): Omit<RuleOutcome, 'rule' | 'scenario'> {
  const own = report.scenarios.find((s) => s.scenario === scenario);
  const theirs = reference.scenarios.find((s) => s.scenario === scenario);
  if (theirs === undefined) return na('not in the reference');
  const mySeed = seedOf(report, scenario);
  const theirSeed = seedOf(reference, scenario);
  if (mySeed !== undefined && theirSeed !== undefined && mySeed !== theirSeed) {
    return na('its seed is not the reference’s: another input');
  }
  const which = samplesFor(own, theirs);
  if (which !== null && 'na' in which) return na(which.na);
  const samples = which?.samples ?? 'completed';
  const current = spreadNamed(samples === 'partial' ? own?.partial : own, params.metric);
  const before = spreadNamed(samples === 'partial' ? theirs.partial : theirs, params.metric);
  if (current?.median == null || before?.median == null) {
    return na(`no median of ${params.metric} on both sides (the metric is absent)`);
  }
  if (current.n < params.minSamples || before.n < params.minSamples) {
    return na(
      `too few samples (${String(current.n)} vs ${String(before.n)}, needs ${String(params.minSamples)})`,
    );
  }
  const pricing = pricingOutcome(params, report, reference, scenario, samples);
  if (pricing !== null) return pricing;
  const kind =
    samples === 'partial'
      ? `partial runs, both ended at ${own?.partial?.endedAt.join(', ') ?? '?'}: `
      : '';
  const was = `${kind}${params.metric} ${num(current.median)} vs ${num(before.median)}`;
  if (before.median === 0) {
    return current.median > params.zeroSlack
      ? {
          outcome: 'fail',
          reason: `${was}: a zero baseline went above ${num(params.zeroSlack)}`,
        }
      : { outcome: 'pass', reason: `${was}: within ${num(params.zeroSlack)} of a zero baseline` };
  }
  const limit = before.median * (1 + params.maxIncreasePct / 100);
  return current.median > limit
    ? {
        outcome: 'fail',
        reason: `${was}: more than ${num(params.maxIncreasePct)}% over the reference (limit ${num(limit)})`,
      }
    : { outcome: 'pass', reason: `${was}: within ${num(params.maxIncreasePct)}%` };
}

export const relativeMedianRule: BudgetRule = {
  id: RULE,
  kind: 'relative',
  check(raw) {
    const parsed = paramsOf(raw);
    return 'error' in parsed ? parsed.error : null;
  },
  evaluate({ report, reference, params: raw }) {
    const parsed = paramsOf(raw);
    if ('error' in parsed) throw new Error(`${RULE}: ${parsed.error}`);
    const { params } = parsed;
    const rule = `${RULE}:${params.metric}`;
    if (reference === null) {
      return [
        {
          rule,
          scenario: null,
          outcome: 'not_applicable',
          reason: 'no reference: the relative rules were not applied',
        },
      ];
    }
    return report.scenarios.map(({ scenario }) => ({
      rule,
      scenario,
      ...judge(params, report, reference, scenario),
    }));
  },
};
