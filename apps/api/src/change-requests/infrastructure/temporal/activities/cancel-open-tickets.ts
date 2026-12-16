// Cancels the PENDING human/interactive tickets of a change request — all of
// them (a redo rewinds the CR past whatever was being waited on; a terminal
// outcome ends every wait) or one slot's (architecture-review Phase 9). A
// cancelled ticket is the audit that nobody will answer it any more.
//
// Repeat property (unbounded retry, Phase 5): idempotent — the port cancels
// only rows still `pending`, so a second call finds none and reports 0.

import type { TicketSlot } from '../../../../agent-execution/core/domain/interactive-ticket.js';
import { getLogger } from '../../../../logger.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';

import { withActivity } from './_correlation.js';

export interface CancelOpenTicketsInput {
  correlationId: string;
  changeRequestId: string;
  scope: 'all' | Omit<TicketSlot, 'changeRequestId'>;
  reason: string;
}

export interface CancelOpenTicketsResult {
  cancelled: number;
}

export function makeCancelOpenTicketsFn(ports: Pick<WorkerPorts, 'tickets'>) {
  return function cancelOpenTicketsFn(
    input: CancelOpenTicketsInput,
  ): Promise<CancelOpenTicketsResult> {
    return withActivity(input.correlationId, async () => {
      const slot: TicketSlot | undefined =
        input.scope === 'all'
          ? undefined
          : { changeRequestId: input.changeRequestId, ...input.scope };
      const rows = await ports.tickets.cancelPending(input.changeRequestId, input.reason, slot);
      if (rows.length > 0) {
        getLogger().info(
          {
            changeRequestId: input.changeRequestId,
            ticketIds: rows.map((r) => r.id),
            reason: input.reason,
          },
          'workflow.tickets.cancelled',
        );
      }
      return { cancelled: rows.length };
    });
  };
}
