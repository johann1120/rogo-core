// Resolving the agent for an activity OF A CHANGE REQUEST — the one place the
// told assurance level joins the cascade (five-signal-design-triage Phase 3).
//
// Every caller that resolves an assignment for a CR goes through here: the
// executor (for the step it runs AND the producer an independence check
// compares against), the hosted-session service, the deep links and the VS
// Code provisioning route, the dev-assessment harness, the CR snapshot. Two of
// them disagreeing about which row is in force is exactly the bug a
// depth-keyed row would otherwise introduce — the executor picking the
// level-3 architect while the deep link resolves the every-level one and hands
// the developer the wrong harness.
//
// The level is a DATA read off the design triage's persisted output — the
// activity hoists `assuranceLevel` for exactly this kind of reader, read
// through `projectStepOutput` — never an argument the workflow has to carry,
// so no workflow file changes.

import { projectStepOutput } from '../../../change-requests/core/domain/step-output-projection.js';
import { getPriorOutputReader } from '../../../change-requests/core/ports/PriorOutputReader.port.js';
import type { ResolvedAssignment } from '../../../shared/core/domain/types.js';
import { type AssignmentLevel, isAssignmentLevel } from '../../../shared/core/domain/types.js';
import { getEffectiveAgentResolver } from '../ports/EffectiveAgentResolver.port.js';

const DESIGN_TRIAGE = 'design_triage';

// The assurance level the CR's design triage resolved, or undefined when it
// has not run (or wrote something the vocabulary does not know — read as "not
// told").
export async function toldAssuranceLevel(
  changeRequestId: string,
): Promise<AssignmentLevel | undefined> {
  const output = await getPriorOutputReader().latestOutput(changeRequestId, DESIGN_TRIAGE);
  // The routing facts' one reader: `forWorkflow` first, a flat record's top level after.
  const level = projectStepOutput(output)?.assuranceLevel;
  return isAssignmentLevel(level) ? level : undefined;
}

export interface ResolveForChangeRequestInput {
  activityType: string;
  repositoryId: string;
  changeRequestId: string;
}

export async function resolveAssignmentForChangeRequest(
  input: ResolveForChangeRequestInput,
): Promise<ResolvedAssignment | null> {
  const assuranceLevel = await toldAssuranceLevel(input.changeRequestId);
  return getEffectiveAgentResolver().resolve({
    activityType: input.activityType,
    repositoryId: input.repositoryId,
    changeRequestId: input.changeRequestId,
    ...(assuranceLevel !== undefined && { assuranceLevel }),
  });
}
