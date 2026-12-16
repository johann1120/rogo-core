import { randomUUID } from 'node:crypto';

import type { Logger } from 'pino';
import type { WorkflowEvent } from '../../../change-requests/core/domain/workflow.js';
import { crLogger, getLogger } from '../../../logger.js';
import { EventLogOrphanError } from '../../core/domain/errors.js';
import {
  encodeEventEnvelope,
  presentId,
  resolveEntityId,
  resolveEntityType,
} from '../../core/domain/workflow-event-log.js';
import { type IEventLog, streamForEvent } from '../../core/ports/EventLog.port.js';
import type { IEventPublisher } from '../../core/ports/EventPublisher.port.js';

export class DurableEventPublisher implements IEventPublisher {
  constructor(
    private readonly log: IEventLog,
    private readonly transient: IEventPublisher,
    private readonly relay: () => Promise<unknown>,
    private readonly logger: Pick<Logger, 'warn'> = getLogger(),
  ) {}

  async publish(event: WorkflowEvent): Promise<void> {
    if (event.type === 'cr.changed') {
      await this.transient.publish(event);
      logPublished(event, { durable: false });
      return;
    }
    const entityType = resolveEntityType(event.type);
    const entityId = resolveEntityId(event);
    const stream = streamForEvent({
      changeRequestId: presentId(event.changeRequestId),
      entityType,
      entityId,
    });
    // The original envelope keeps an absent eventId empty. The durable id is separate and
    // minted only for an event that did not already carry its workflow's retry identity.
    try {
      await this.log.append(stream, {
        eventId: event.eventId ?? randomUUID(),
        eventType: event.type,
        changeRequestId: presentId(event.changeRequestId),
        correlationId: event.correlationId,
        occurredAt: new Date(event.occurredAt),
        entityType,
        entityId,
        eventData: event.data,
        envelope: encodeEventEnvelope(event),
      });
    } catch (error) {
      if (!(error instanceof EventLogOrphanError)) throw error;
      this.logger.warn(
        { changeRequestId: event.changeRequestId, eventType: event.type, eventId: event.eventId },
        'events.orphan_cr.skipped',
      );
      // A signal outlives its CR. Preserve its original transport even though history cannot
      // retain the deleted owner; a Redis failure must reach the source signal's retry path.
      await this.transient.publish(event);
      logPublished(event, { durable: false, stream });
      return;
    }
    await this.relay();
    logPublished(event, { durable: true, stream });
  }
}

// One debug line per published event (run-logging 15.2): the detail of how, under the event's own
// change request.
function logPublished(event: WorkflowEvent, how: { durable: boolean; stream?: string }): void {
  const crId = presentId(event.changeRequestId);
  const log = crId === null ? getLogger() : crLogger(crId);
  log.debug(
    {
      type: event.type,
      ...(event.eventId !== undefined && { eventId: event.eventId }),
      ...how,
    },
    'event.published',
  );
}
