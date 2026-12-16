// Exact planner input shared by validators and requirement evidence. The stored schemas and
// canonical renderer own its shape; this view does not read a mutable plan export.
import { type PlanFile, RELEASE_PLAN_DELIVERY, storedReleasePlanSchema } from '@rogo/api-schemas';
import { z } from 'zod';

import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import {
  referencedDeliveryOf,
  type UpstreamDelivery,
  type UpstreamReads,
} from '../domain/prior-output.js';
import { amendedPhases } from '../pipeline/plan-amendments/plan-amendments.js';
import type { PhaseOutput } from '../ports/PriorOutputReader.port.js';
import { planPhaseAt } from './phase-planner/render.js';
import { plannerLevel } from './release-plan/level.js';
import { releasePlanPhasesOf } from './release-plan/renderers.js';
import { plannedManifestSpecs } from './requirement-spec-links.js';

// A historical accepted plan may explicitly owe no phases/steps. Reuse every stored field,
// default and ceiling; relax only presence-empty arrays, never a missing/malformed array.
const stored = storedReleasePlanSchema.out;
const phase = stored.shape.phases.element;
const acceptedPlanSchema = z.pipe(
  storedReleasePlanSchema.in,
  stored.extend({
    phases: z.array(phase.extend({ steps: z.array(phase.shape.steps.unwrap().element) })),
  }),
);

export type PlanPhases = Pick<PlanFile, 'phases'>;

/** The accepted declaration grants only its literal phase and step paths. */
export function acceptedPhaseWork(phase: PlanPhases['phases'][number]): string[] {
  return [...new Set([...phase.files, ...phase.steps.flatMap((step) => step.files)])];
}

export interface AcceptedPlan {
  readonly recordId: string;
  readonly output: Record<string, unknown>;
  readonly plan: PlanPhases;
  readonly empty: boolean;
}

export class AcceptedPlanUnreadableError extends Error {
  constructor(
    readonly why: 'missing_plan_delivery' | 'wrong_plan_contract' | 'plan_schema_invalid',
    message: string,
  ) {
    super(message);
    this.name = 'AcceptedPlanUnreadableError';
  }
}

/** The handed planner delivery only. An absent exact source never falls back to the latest. */
export function acceptedPlanOf(upstream: UpstreamReads, consumer?: UpstreamDelivery): AcceptedPlan {
  const source = referencedDeliveryOf(
    upstream,
    { level: plannerLevel.id, doer: plannerLevel.doer },
    consumer,
  );
  if (source === undefined)
    throw new AcceptedPlanUnreadableError(
      'missing_plan_delivery',
      'the handed planner delivery is missing',
    );
  return planFromDelivery(source, upstream);
}

function planFromDelivery(source: UpstreamDelivery, upstream: UpstreamReads): AcceptedPlan {
  const read = readDoerDelivery(source.output, { extension: RELEASE_PLAN_DELIVERY });
  if (!RELEASE_PLAN_DELIVERY.contractIds.includes(read.contractId ?? ''))
    throw new AcceptedPlanUnreadableError(
      'wrong_plan_contract',
      `record ${source.recordId} is not a planner delivery`,
    );
  const parsed = acceptedPlanSchema.safeParse(read.payload);
  if (!parsed.success)
    throw new AcceptedPlanUnreadableError(
      'plan_schema_invalid',
      `planner record ${source.recordId} has unreadable phase specifications: ${z.prettifyError(parsed.error)}`,
    );
  // The person-approved amendments laid over the delivery (`plan-amendments.ts`): every reader of the
  // accepted plan reads the amended steps; the delivery and its digests are never rewritten.
  const phases = amendedPhases(releasePlanPhasesOf(parsed.data), upstream.planAmendments);
  return {
    recordId: source.recordId,
    output: source.output,
    plan: { phases },
    empty: phases.length === 0,
  };
}

/** Applicable planned specs retain each accepted phase's own referenced plan revision. */
export function referencedManifestSpecs(
  upstream: UpstreamReads,
  base: PlanPhases | null,
  phases: readonly PhaseOutput[],
): string[] {
  const specs = plannedManifestSpecs(base);
  for (const phase of phases) {
    const plan = acceptedPlanOf(upstream, phase);
    const planned = planPhaseAt(plan.plan, phase.phaseNumber);
    if (planned === null)
      throw new AcceptedPlanUnreadableError(
        'plan_schema_invalid',
        `planner record ${plan.recordId} has no phase at position ${String(phase.phaseNumber)} for delivery ${phase.recordId}`,
      );
    specs.push(...planned.steps.flatMap((step) => step.verifiedBy?.specs ?? []));
  }
  return specs;
}
