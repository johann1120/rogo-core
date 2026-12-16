// Completion describes responsibility; existing park controls own recovery and authorization.
import type { CompletionHandoff } from '@rogo/api-schemas';

import { completionRoutePark } from '../domain/completion-action-routing.js';
import type { StepParkOutcome } from '../domain/step-park-outcome.js';

export function completionParkOf(handoff: CompletionHandoff): StepParkOutcome {
  const actions = handoff.assessment.unresolved;
  const environment = actions.find((action) => action.owner.capability === 'environment_recovery');
  const capability = (environment ?? actions[0])?.owner.capability;
  if (capability === undefined) return { kind: 'failure', reason: 'unknown' };
  return completionRoutePark(capability);
}

export function completionHandoffReason(handoff: CompletionHandoff): string {
  return handoff.assessment.unresolved
    .map(
      (action) =>
        `${action.conditionId}: ${action.evidence?.reason ?? action.reasonId} (${action.owner.capability})`,
    )
    .join('; ');
}
