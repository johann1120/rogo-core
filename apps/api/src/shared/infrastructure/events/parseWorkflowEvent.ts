// Inverse of RedisStreamsEventPublisher.publish — turns the field-pairs
// array ioredis returns from XREADGROUP back into a typed WorkflowEvent.

import type {
  WorkflowEvent,
  WorkflowEventType,
} from '../../../change-requests/core/domain/workflow.js';
import { getLogger } from '../../../logger.js';
import type { StreamMessageIdentity } from './StreamConsumerLoop.js';

// The publisher writes '' for an absent optional field (a stream entry has
// no null); read it back as absent.
function optionalField(map: Map<string, string>, key: string): string | undefined {
  const raw = map.get(key);
  return raw !== undefined && raw !== '' ? raw : undefined;
}

// Names what is missing, and what the entry does say, so the stuck message can be found.
function missingFieldError(map: Map<string, string>): Error {
  const missing = ['type', 'correlationId', 'changeRequestId', 'occurredAt'].filter(
    (key) => !map.has(key),
  );
  const known = ['type', 'changeRequestId', 'eventId']
    .filter((key) => map.has(key))
    .map((key) => `${key}=${map.get(key) ?? ''}`);
  return new Error(
    `parseWorkflowEvent: stream message is missing required field(s) ${missing.join(', ')}` +
      (known.length > 0 ? ` (${known.join(', ')})` : ''),
  );
}

export function parseWorkflowEvent(fields: string[]): WorkflowEvent {
  const map = new Map<string, string>();
  for (let i = 0; i < fields.length - 1; i += 2) {
    // eslint-disable-next-line security/detect-object-injection -- `i` is a numeric loop counter, not user input
    const key = fields[i];
    const value = fields[i + 1];
    if (key === undefined || value === undefined) continue;
    map.set(key, value);
  }

  const type = map.get('type');
  const correlationId = map.get('correlationId');
  const changeRequestId = map.get('changeRequestId');
  const occurredAt = map.get('occurredAt');
  if (
    type === undefined ||
    correlationId === undefined ||
    changeRequestId === undefined ||
    occurredAt === undefined
  ) {
    throw missingFieldError(map);
  }

  const phaseId = optionalField(map, 'phaseId');
  const eventId = optionalField(map, 'eventId');

  let data: Record<string, unknown> = {};
  const dataRaw = map.get('data');
  if (dataRaw !== undefined) {
    try {
      const parsed: unknown = JSON.parse(dataRaw);
      if (parsed !== null && typeof parsed === 'object') {
        data = parsed as Record<string, unknown>;
      }
    } catch (error) {
      // Malformed data — the event is still delivered, with an empty record, and acked as
      // before; the line names the field and the event so the loss is visible.
      getLogger().warn(
        {
          field: 'data',
          type,
          changeRequestId,
          correlationId,
          ...(eventId !== undefined && { eventId }),
          err: error,
        },
        'workflow_event.field.malformed',
      );
    }
  }

  return {
    type: type as WorkflowEventType,
    correlationId,
    changeRequestId,
    ...(phaseId !== undefined && { phaseId }),
    occurredAt,
    data,
    ...(eventId !== undefined && { eventId }),
  };
}

// Which event a parsed message is: the `StreamReader.identify` of every
// `rogo:events` reader, so its handler runs inside the event's correlation.
export function identifyWorkflowEvent(event: WorkflowEvent): StreamMessageIdentity {
  return {
    correlationId: event.correlationId,
    type: event.type,
    changeRequestId: event.changeRequestId,
    ...(event.eventId !== undefined && { eventId: event.eventId }),
  };
}
