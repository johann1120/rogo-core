// Pure selectors over the requirements the intake produced and the plan that
// (eventually) assigns each one to a phase. Same idioms as
// `features/plan-progress/derive.ts`'s `releasePlan()`: find the LATEST
// record for the activity via `.findLast(...)`, parse its contract payload,
// fall back to an empty/neutral shape on a miss rather than throwing.

import {
  type AssessmentRequirement,
  storedReleasePlanSchema,
  storedSubmitDesignSchema,
  submitAssessmentSchema,
} from '@rogo/api-schemas';
import { contractPayload } from '@/change-requests/components/cr-detail/stepPanelKit';
import { runTreeReader } from './runTree';
import type { CrSnapshot } from './snapshotTypes';

export function requirementsOf(snapshot: CrSnapshot): readonly AssessmentRequirement[] {
  const record = snapshot.crActivityRecords.findLast((r) => r.activityType === 'request_intake');
  const parsed = submitAssessmentSchema.safeParse(contractPayload(record ?? null));
  return parsed.success ? parsed.data.requirements : [];
}

// A D-id (unlike an R-id) is not born at intake — a design creates it, from a
// decision it made, anywhere in the pipeline. So this walks every record
// (CR-level and every phase's), not just one well-known activity, keeping
// the first statement recorded for an id if more than one design touched it.
export interface DerivedRequirement {
  readonly id: string;
  readonly statement: readonly string[];
  readonly rationale: string;
  readonly fromDecisionId: string;
}

export function derivedRequirementsOf(snapshot: CrSnapshot): readonly DerivedRequirement[] {
  // The current run's designs (`runTree.ts`).
  const records = runTreeReader(snapshot).currentRunRecords();
  const byId = new Map<string, DerivedRequirement>();
  for (const record of records) {
    const parsed = storedSubmitDesignSchema.safeParse(contractPayload(record));
    if (!parsed.success) continue;
    for (const d of parsed.data.derivedRequirements) {
      if (!byId.has(d.id)) byId.set(d.id, d);
    }
  }
  return [...byId.values()];
}

// What `RequirementChip` resolves an id to — an original requirement (full
// ISO-29148 shape, acceptance criteria included) or one a design derived
// from its own decision (statement + why, no acceptance criteria of its
// own). One id namespace (`requirementRefSchema`, `[RD]\d+`), one lookup.
export type RequirementDetail =
  | { readonly kind: 'assessment'; readonly requirement: AssessmentRequirement }
  | { readonly kind: 'derived'; readonly requirement: DerivedRequirement };

export function requirementById(snapshot: CrSnapshot, id: string): RequirementDetail | null {
  const assessment = requirementsOf(snapshot).find((r) => r.id === id);
  if (assessment !== undefined) return { kind: 'assessment', requirement: assessment };
  const derived = derivedRequirementsOf(snapshot).find((r) => r.id === id);
  return derived === undefined ? null : { kind: 'derived', requirement: derived };
}

export type RequirementAssignment =
  | { readonly kind: 'satisfied'; readonly phaseNumber: number; readonly title: string }
  | { readonly kind: 'unassigned' }
  | { readonly kind: 'no-plan' };

export function requirementAssignment(snapshot: CrSnapshot, id: string): RequirementAssignment {
  // The current run's plan (`runTree.ts`).
  const record = runTreeReader(snapshot)
    .currentRunRecords(null)
    .findLast((r) => r.activityType === 'release_planner');
  const parsed = storedReleasePlanSchema.safeParse(contractPayload(record ?? null));
  if (!parsed.success) return { kind: 'no-plan' };

  const index = parsed.data.phases.findIndex((phase) => phase.satisfies.includes(id));
  if (index === -1) return { kind: 'unassigned' };

  // eslint-disable-next-line security/detect-object-injection -- index is our own cursor into a local array (findIndex above)
  const plannedPhase = parsed.data.phases[index];
  // eslint-disable-next-line security/detect-object-injection -- index is our own cursor into a local array (findIndex above)
  const phaseRow = snapshot.phases[index]?.phase;
  return {
    kind: 'satisfied',
    phaseNumber: phaseRow?.phaseNumber ?? index + 1,
    title: phaseRow?.phaseName ?? plannedPhase?.title ?? '',
  };
}
