// Fans each event out to its CR's Socket.io room. Depends on
// IRealtimeBroadcaster — never on socket.io directly (P6-D13). Wire event
// name is the WorkflowEvent.type string verbatim (P6-D12, OCP).

import type { WorkflowEvent } from '../../../../change-requests/core/domain/workflow.js';
import type { IRealtimeBroadcaster } from '../../../core/ports/RealtimeBroadcaster.port.js';

import type { IEventConsumer } from '../IEventConsumer.js';

export class SocketIOFanoutConsumer implements IEventConsumer {
  constructor(private readonly broadcaster: IRealtimeBroadcaster) {}

  consume(event: WorkflowEvent): Promise<void> {
    // Phase 10 — only CR-scoped events fan out to a `cr:{id}` room. Non-`cr.`
    // events (none today; defensive against future stream additions) are
    // skipped so they don't reach the wrong room.
    if (!event.type.startsWith('cr.')) return Promise.resolve();
    // Wire shape MUST match WorkflowEventOnWire / the replay endpoint so the
    // client reducer can treat live + replayed events the same way (P6-D10).
    // Earlier this method spread `event.data` onto the top level — that
    // broke the reducer's `ev.data['activityRecordId']` reads silently in
    // the browser console while the workflow still completed via DB-poll.
    this.broadcaster.broadcastToCr(event.changeRequestId, event.type, {
      type: event.type,
      correlationId: event.correlationId,
      changeRequestId: event.changeRequestId,
      phaseId: event.phaseId ?? null,
      occurredAt: event.occurredAt,
      data: event.data,
    });
    return Promise.resolve();
  }
}
