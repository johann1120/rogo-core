import { getSessionAnchors } from '../../../../agent-execution/core/ports/SessionAnchors.port.js';
import { getRunInterventions } from '../../ports/RunInterventions.port.js';

export async function clearRedoSessions(
  changeRequestId: string,
  stepPrefixes: readonly string[],
): Promise<void> {
  await getSessionAnchors().clearSteps(changeRequestId, stepPrefixes);
  await getRunInterventions().clearSteps(changeRequestId, stepPrefixes);
}
