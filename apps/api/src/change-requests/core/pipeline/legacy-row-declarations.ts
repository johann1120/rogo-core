// The level declaration fields of a FROZEN row, and the one place a row frozen before them is read
// (plan-review-on-the-shared-doer-reviewer-base 5.2). Every row the step tables build today that
// dispatches a level carries its declaration's fields (`doer-reviewer/gate-rows.ts`
// `levelRowFieldsOf`): the doers of its upstream levels, whether its gate routes a design
// correction, whether its doer continues over a budget ceiling. A change request started before
// them runs the rows it froze, which carry none — so this module answers for such a row what the
// code answered before the fields existed, by the activity types those rows were built with. Their
// answers equal the fields today's tables write, so a history replays and a frozen run reads the
// same either way, and `WORKFLOW_VERSION` stays.
//
// The only module that names the levels' activity types in order to read a row (Phase 6.3 exempts
// it): every reader of a frozen row reads it through the functions below, never through a name.
//
// Pure, no imports beyond types: it rides in the workflow bundle.

import type { GateDoers } from '../domain/prior-output.js';
import type { GateCycleStepConfig, WorkflowStepRow } from '../domain/workflow.js';

// What the legacy rows were built with: the architect's, the detailed design's and the planner's
// doers, the developer.
const ARCHITECT = 'solution_architect';
const DETAILED_DESIGN = 'detailed_design';
const PLANNER = 'release_planner';
const DEVELOPER = 'developer';

// The upstream doers of a legacy row's producer: the plan gate's (and the planner's row) the two
// designs, the developer's — the phase's code review, the final review, the phase's developer row
// — every design level and the plan. A design's own rows had none read off them before.
const LEGACY_UPSTREAM: ReadonlyMap<string, readonly string[]> = new Map([
  [PLANNER, [ARCHITECT, DETAILED_DESIGN]],
  [DEVELOPER, [ARCHITECT, DETAILED_DESIGN, PLANNER]],
]);

/**
 * The doers a frozen gate row's level builds on, root first: what the row carries, else — on a row
 * frozen before it carried them — its producer's legacy upstream (the planner's gate: the two
 * designs; the developer's gates: both designs and the plan; any other: none).
 */
export function upstreamProducersOfGate(config: GateCycleStepConfig): readonly string[] {
  return config.upstreamProducers ?? LEGACY_UPSTREAM.get(config.producerActivityType) ?? [];
}

/**
 * The two sides of a frozen gate row as its reviewers' role-relative `prior_output` directives
 * read them (`of`, 5.2): the producer whose delivery they judge, and the doers its level builds on,
 * root first (`upstreamProducersOfGate`). On the final review's row frozen with its reviewer as its
 * own inert producer — before the final review sent its fixes to the developer (`step-tables.ts`),
 * a row that names its producer among its validators — the final review still judged the
 * developer's deliveries and every level they build on, by name: there the developer and its
 * legacy upstream, the answer those names gave.
 */
export function reviewedSidesOfGate(config: GateCycleStepConfig): GateDoers {
  if (!producerReviewsItself(config)) {
    return { reviewed: config.producerActivityType, upstream: upstreamProducersOfGate(config) };
  }
  return {
    reviewed: DEVELOPER,
    upstream: config.upstreamProducers ?? LEGACY_UPSTREAM.get(DEVELOPER) ?? [],
  };
}

// Whether a gate's producer is one of its own validators (an inert producer): at any level.
function producerReviewsItself(config: GateCycleStepConfig): boolean {
  const byLevel = config.validatorsByLevel;
  const lists =
    byLevel === undefined ? [config.validatorActivityTypes] : [byLevel[1], byLevel[2], byLevel[3]];
  return lists.some((list) => list.includes(config.producerActivityType));
}

/** Whether a frozen gate row routes a design correction: what it carries, else the plan gate. */
export function routesDesignCorrections(config: GateCycleStepConfig): boolean {
  return config.routesDesignCorrections ?? config.producerActivityType === PLANNER;
}

/**
 * Whether a run of `activityType` dispatched from a frozen row continues over a budget ceiling: what
 * the row carries — the activity row of its doer, or a gate row for its producer's re-run — else, on
 * a row frozen before it, or no row of the run's, the developer.
 */
export function continuesAcrossBudget(
  row: WorkflowStepRow | undefined,
  activityType: string,
): boolean {
  const declared = declaredContinuation(row, activityType);
  return declared ?? activityType === DEVELOPER;
}

function declaredContinuation(
  row: WorkflowStepRow | undefined,
  activityType: string,
): boolean | undefined {
  if (row?.kind === 'activity' && row.activityType === activityType)
    return row.config.continuesAcrossBudget;
  if (row?.kind === 'gate_cycle' && row.config.producerActivityType === activityType)
    return row.config.continuesAcrossBudget;
  return undefined;
}

/**
 * The doer side of a version-1 correction batch, which named no activity type: always the plan
 * gate's producer, the only gate whose rows routed a correction then
 * (`review-protocol/design-correction.ts` `correctionProducerOf`).
 */
export const LEGACY_CORRECTION_PRODUCER = PLANNER;
