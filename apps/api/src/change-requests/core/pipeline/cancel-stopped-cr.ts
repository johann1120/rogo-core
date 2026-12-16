// Cancellation after the execution is stopped, shared by recovery and operator controls.
import type { CrProgressState } from '@rogo/api-schemas';

import { getInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { getEventPublisher } from '../../../shared/core/ports/EventPublisher.port.js';
import type { WorkflowEvent } from '../domain/workflow.js';
import { getCrChangeNotifier } from '../ports/CrChangeNotifier.port.js';
import { getCrEvidence } from '../ports/CrEvidence.port.js';
import { clearFor } from '../state/clear.js';

export async function cancelledCrState(
  state: CrProgressState,
  evidenceKey: string,
  at: string,
): Promise<CrProgressState> {
  const evidence =
    state.park === null
      ? null
      : await getCrEvidence().save({
          changeRequestId: state.crId,
          generation: state.generation,
          key: evidenceKey,
          kind: 'retired_park',
          payload: { park: state.park },
        });
  return clearFor(state, {
    kind: 'terminal',
    outcome: 'cancelled',
    at,
    ...(evidence === null ? {} : { retiredParkRef: { kind: 'event', id: evidence.id } }),
  }).state;
}

export async function finishCrCancellation(
  crId: string,
  event: WorkflowEvent,
  changed: boolean,
): Promise<number> {
  const tickets = await getInteractiveTicketService().cancelPending(crId, 'workflow cancelled');
  await getEventPublisher().publish(event);
  if (changed) await getCrChangeNotifier().bump(crId, 'cr.status');
  return tickets.length;
}
