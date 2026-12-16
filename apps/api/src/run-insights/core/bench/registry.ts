// The bench's registry file (post-deploy-bench 0.3) — the one place a suite, a measurer or a budget
// rule is added: one entry each, under its own id, as `change-requests/core/levels/checks.ts` is
// for checks. The framework (`framework/`) never imports this file or what it lists; they plug
// into it (`.dependency-cruiser.cjs`, `bench-framework-imports-no-entry`). The framework specs run
// against every entry here.

import type { BenchReport, BenchScenario, CrNumbers } from './framework/domain.js';
import type { MeasureInput } from './framework/ports.js';
import { createBenchRegistry } from './framework/registry-factory.js';
import { type ReportView, renderComparison, renderReport } from './framework/render.js';
import { buildSuiteReport } from './framework/summary.js';
import { designExecutionMeasurer, executionMeasurer } from './measurers/design-execution.js';
import { designInputMeasurer } from './measurers/design-input.js';
import { designLevelsMeasurer } from './measurers/design-levels.js';
import { designPricingMeasurer } from './measurers/design-pricing.js';
import { isDesignActivity } from './measurers/design-steps.js';
import { designTimingMeasurer } from './measurers/design-timing.js';
import { isPlanningActivity, planningPlanMeasurer } from './measurers/planning-plan.js';
import {
  depthMatchedRule,
  noHandoffRefusalRule,
  scenariosCompletedRule,
  seedAcceptedRule,
} from './rules/hard.js';
import { relativeMedianRule } from './rules/relative-median.js';
import { DESIGN_SUITE, DESIGN_SUMMARY_METRICS, DESIGN_VIEW } from './suites/design.js';
import { PLANNING_SUITE, PLANNING_VIEW } from './suites/planning.js';

export const MEASURERS = {
  'design.input': designInputMeasurer,
  'design.timing': designTimingMeasurer,
  'design.levels': designLevelsMeasurer,
  'design.pricing': designPricingMeasurer,
  'design.execution': designExecutionMeasurer,
  'planning.execution': executionMeasurer(
    'planning.execution',
    (activity) => isDesignActivity(activity) || isPlanningActivity(activity),
  ),
  'planning.plan': planningPlanMeasurer,
} as const;

export const BUDGET_RULES = {
  'hard.scenarios-completed': scenariosCompletedRule,
  'hard.depth-matched': depthMatchedRule,
  'hard.seed-accepted': seedAcceptedRule,
  'hard.no-handoff-refusal': noHandoffRefusalRule,
  'relative.median': relativeMedianRule,
} as const;

export const SUITES = {
  design: DESIGN_SUITE,
  planning: PLANNING_SUITE,
} as const;

// Each suite's report view, as `--compare` renders two of its reports side by side.
export const SUITE_VIEWS: Readonly<Record<keyof typeof SUITES, ReportView>> = {
  design: DESIGN_VIEW,
  planning: PLANNING_VIEW,
};

/** A suite's report view; throws on a suite nobody registered. */
export function suiteViewOf(suite: string): ReportView {
  const view = Object.entries(SUITE_VIEWS).find(([id]) => id === suite)?.[1];
  if (view === undefined) {
    throw new Error(`no bench suite ${suite} (registered: ${Object.keys(SUITES).join(', ')})`);
  }
  return view;
}

// Built at import: a broken entry fails here, never in a run.
export const BENCH_REGISTRY = createBenchRegistry({
  suites: SUITES,
  measurers: MEASURERS,
  rules: BUDGET_RULES,
});

// ── the design suite, as the CLI and its specs call it ───────────────────────

/** One CR's design numbers, from its timing report and its records. */
export function designNumbersOf(input: MeasureInput): CrNumbers {
  return BENCH_REGISTRY.numbersOf('design', input);
}

export function buildDesignReport(args: {
  label: string;
  date: string;
  runsPerScenario: number;
  scenarios: readonly BenchScenario[];
  crs: readonly CrNumbers[];
  failures: BenchReport['failures'];
}): BenchReport {
  return buildSuiteReport(DESIGN_SUMMARY_METRICS, args);
}

export function renderDesignReport(report: BenchReport): string {
  return renderReport(DESIGN_VIEW, report);
}

export function renderDesignComparison(
  a: BenchReport,
  b: BenchReport,
  options: { acrossModels?: boolean } = {},
): string {
  return renderComparison(DESIGN_VIEW, a, b, options);
}
