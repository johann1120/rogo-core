import { projectedParkEvent } from '../../core/decide/park-triage/history.js';

// The `rogo-decisions` consumer (_plans/jev/jev-pilots-implementation.md 4.2, 4.3): a `cr.blocked`
// is triaged — its row claimed `pending` before the model is asked, and this message acked once
// the claim is in, so a person who acts while the model answers finds the row; the answer comes in
// behind the ack and bumps the change request. Every event that can answer a resumed park —
// another park, an activity starting or completing, a phase or the change request completing — is
// looked at for `resume_alone_passes`'s outcome label.
//
// The gate comment ledger's outcome labels ride the same stream (5.3): a gate round rejected, a
// gate run out of cycles, the step after a gate starting.
//
// The group is created at `$`: a park from before it existed is the backstop's (at boot). Every
// failure is logged and the message acked; `onParked` and `observe` never throw.

import type { EventLogRow } from '../../../shared/core/domain/event-log.js';
import {
  resolveEntityId,
  resolveEntityType,
} from '../../../shared/core/domain/workflow-event-log.js';
import type { IEventConsumer } from '../../../shared/infrastructure/events/IEventConsumer.js';
import type { GateLedgerOutcomes } from '../../core/decide/gate-ledger/outcomes.js';
import type { ParkOutcomes } from '../../core/decide/park-triage/outcomes.js';
import type { ParkTriage } from '../../core/decide/park-triage/ParkTriage.js';
import type { WorkflowEvent } from '../../core/domain/workflow.js';

export class DecisionsConsumer implements IEventConsumer {
  constructor(
    private readonly triage: Pick<ParkTriage, 'onParked'>,
    private readonly outcomes: Pick<ParkOutcomes, 'observe'>,
    private readonly ledger?: Pick<GateLedgerOutcomes, 'observe'>,
  ) {}

  async consume(event: WorkflowEvent): Promise<void> {
    if (event.type === 'cr.changed') return;
    const row = asLogRow(event);
    // The outcome of the park before this one first: a new park ends its window.
    await this.outcomes.observe(row);
    const park = await projectedParkEvent(row);
    if (park !== null) await this.outcomes.observe(park);
    await this.ledger?.observe(row);
    if (event.type === 'cr.blocked' || event.type === 'cr.state.changed')
      await this.triage.onParked(row);
  }
}

// The event as the archiver keeps it, so core reads a park the one way.
export function asLogRow(event: WorkflowEvent): EventLogRow {
  const at = new Date(event.occurredAt);
  return {
    id: event.eventId ?? `stream:${event.type}:${event.occurredAt}`,
    ...(event.eventId !== undefined && { eventId: event.eventId }),
    eventType: event.type,
    changeRequestId: event.changeRequestId,
    correlationId: event.correlationId,
    occurredAt: at,
    entityType: resolveEntityType(event.type),
    entityId: resolveEntityId(event),
    eventData: event.data,
    createdAt: at,
  };
}
