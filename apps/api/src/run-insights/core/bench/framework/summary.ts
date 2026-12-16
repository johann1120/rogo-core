// A run's report (moved from `scripts/design-bench/report.ts`, post-deploy-bench 0.1): every CR's
// numbers and, per scenario, the median and spread (min–max) of each summary metric over the runs
// whose depth matched — a run whose depth did not is flagged and left out. Pure.
//
// A failed drive measured as far as it got (`completed: false`, plan-review-on-the-shared-doer-
// reviewer-base 0.6) is never one of those runs: its numbers are summed apart, in the scenario's
// `partial`, so a relative rule never reads an early failure as the same work as a completed run.

import type {
  BenchFailure,
  BenchReport,
  BenchScenario,
  CrNumbers,
  PartialSummary,
  ScenarioSummary,
  Spread,
} from './domain.js';
import type { SummaryMetric } from './ports.js';

/** The median of `values`: the middle one, or the mean of the two middle ones. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted.at(mid) ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted.at(mid - 1) ?? 0) + upper) / 2;
}

export function spreadOf(values: readonly (number | null)[]): Spread {
  const present = values.filter((value): value is number => value !== null);
  return {
    median: median(present),
    min: present.length === 0 ? null : Math.min(...present),
    max: present.length === 0 ? null : Math.max(...present),
    n: present.length,
  };
}

/** A CR that reached its stop: every report from before 0.6 has only these. */
export function isCompleted(cr: CrNumbers): boolean {
  return cr.completed !== false;
}

function spreadsOf(metrics: readonly SummaryMetric[], crs: readonly CrNumbers[]) {
  return metrics.map(({ name, read }) => ({ name, spread: spreadOf(crs.map((cr) => read(cr))) }));
}

function partialOf(
  metrics: readonly SummaryMetric[],
  partial: readonly CrNumbers[],
): PartialSummary {
  const counted = partial.filter((cr) => cr.depthMatched);
  return {
    runs: partial.length,
    depthMismatched: partial.length - counted.length,
    endedAt: [...new Set(partial.map((cr) => cr.endedAt ?? '?'))].toSorted((a, b) =>
      a.localeCompare(b),
    ),
    metrics: spreadsOf(metrics, counted),
  };
}

export function summarize(
  metrics: readonly SummaryMetric[],
  scenario: BenchScenario,
  crs: readonly CrNumbers[],
): ScenarioSummary {
  const mine = crs.filter((cr) => cr.scenario === scenario.scenario);
  const own = mine.filter((cr) => isCompleted(cr));
  const partial = mine.filter((cr) => !isCompleted(cr));
  const counted = own.filter((cr) => cr.depthMatched);
  return {
    scenario: scenario.scenario,
    expectedDepth: scenario.expectedDepth,
    runs: own.length,
    depthMismatched: own.length - counted.length,
    metrics: spreadsOf(metrics, counted),
    inputs: mine.map((cr) => cr.input),
    ...(partial.length > 0 && { partial: partialOf(metrics, partial) }),
  };
}

export function buildSuiteReport(
  metrics: readonly SummaryMetric[],
  args: {
    label: string;
    date: string;
    runsPerScenario: number;
    scenarios: readonly BenchScenario[];
    crs: readonly CrNumbers[];
    failures: readonly BenchFailure[];
  },
): BenchReport {
  return {
    label: args.label,
    date: args.date,
    runsPerScenario: args.runsPerScenario,
    scenarios: args.scenarios.map((scenario) => summarize(metrics, scenario, args.crs)),
    crs: [...args.crs],
    failures: [...args.failures],
  };
}

/** A summary's spread of the number named `name`; undefined when it has none. */
export function spreadNamed(
  summary: Pick<ScenarioSummary, 'metrics'> | undefined,
  name: string,
): Spread | undefined {
  return summary?.metrics.find((metric) => metric.name === name)?.spread;
}
