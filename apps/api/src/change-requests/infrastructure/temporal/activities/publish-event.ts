// Stamps `occurredAt` (workflows can't call `new Date()` — P5-D11) and
// forwards to IEventPublisher.
//
// Repeat property: idempotent on `eventId`. The workflow assigns a
// deterministic id (`<workflowId>:<seq>`) and the publisher + the event_log
// archiver dedupe on it (unique `event_log.event_id`), so a retry after a
// Redis blip re-sends the same id and the second copy is dropped downstream.
// Only the stamped `occurredAt` differs between attempts, and the first
// accepted copy wins.

import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import type { WorkflowEvent, WorkflowEventType } from '../../../core/domain/workflow.js';

import { withActivity } from './_correlation.js';

export interface PublishEventInput {
  eventId: string;
  type: WorkflowEventType;
  correlationId: string;
  changeRequestId: string;
  phaseId?: string;
  data: Record<string, unknown>;
}

export function makePublishEventFn(ports: Pick<WorkerPorts, 'events'>) {
  return async function publishEventFn(input: PublishEventInput): Promise<void> {
    await withActivity(input.correlationId, async () => {
      const event: WorkflowEvent = {
        eventId: input.eventId,
        type: input.type,
        correlationId: input.correlationId,
        changeRequestId: input.changeRequestId,
        occurredAt: new Date().toISOString(),
        data: input.data,
      };
      if (input.phaseId !== undefined) event.phaseId = input.phaseId;
      await ports.events.publish(event);
    });
  };
}
