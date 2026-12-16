import type { CompletionDeclaration, PlanFile, UpstreamRef } from '@rogo/api-schemas';

import { getLogger } from '../../../logger.js';
import type { UpstreamReads } from '../domain/prior-output.js';
import { acceptedPlanOf, type PlanPhases } from './accepted-plan.js';
import { planPhaseAt } from './phase-planner/render.js';

export interface PlanPhaseReferences {
  readonly completionPolicy?: CompletionDeclaration | undefined;
  readonly upstreamReads?: UpstreamReads | undefined;
  readonly reviewed?: UpstreamRef | undefined;
}

// PhaseSynthesizer numbers rows by their position in the accepted plan, not by its ids:
// a deviation can leave P2 as the first remaining phase. Every host must hand
// the same phase to the developer's final-step gate, including committed results.
export async function resolvePlanPhaseId(
  input: {
    phaseId: string | null;
    phaseNumber?: number;
    worktreePath: string;
    crDocsDir: string;
  },
  readers: {
    readPhase: (id: string) => Promise<{ phaseNumber: number } | null>;
    readLegacyPlan: (worktreePath: string, crDocsDir: string) => Promise<PlanFile | null>;
    onError?: (error: unknown) => void;
  },
  references: PlanPhaseReferences = {},
): Promise<string | null> {
  if (input.phaseId === null) return null;
  try {
    const phase = input.phaseNumber === undefined ? await readers.readPhase(input.phaseId) : null;
    const number = input.phaseNumber ?? phase?.phaseNumber;
    if (number === undefined) return null;
    const plan =
      references.completionPolicy === undefined
        ? await readers.readLegacyPlan(input.worktreePath, input.crDocsDir)
        : exactPlanOf(references);
    return plan === null ? null : (planPhaseAt(plan, number)?.id ?? null);
  } catch (error) {
    // The developer's final-step gate then has no plan phase id. A caller that passes no
    // `onError` still gets the line, under the name the others use.
    if (readers.onError === undefined) {
      getLogger().warn({ err: error }, 'contract_run.plan_phase_id.unresolved');
    } else {
      readers.onError(error);
    }
    return null;
  }
}

function exactPlanOf(references: PlanPhaseReferences): PlanPhases {
  const reads = references.upstreamReads;
  if (reads === undefined) throw new Error('The accepted planner input is unavailable');
  const ref = references.reviewed;
  const consumer =
    ref === undefined
      ? undefined
      : (reads.deliveriesById?.get(ref.recordId) ??
        [...reads.deliveries.values()].find((entry) => entry.recordId === ref.recordId));
  if (ref !== undefined && consumer === undefined)
    throw new Error('The accepted report input is unavailable');
  return acceptedPlanOf(reads, consumer).plan;
}
