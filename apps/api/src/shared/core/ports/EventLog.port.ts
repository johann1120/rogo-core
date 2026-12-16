// Durable history is distinct from current CR state. An optional envelope is an opaque,
// already-serialized transport projection, queued atomically with the event.
interface EventLogFields {
  eventType: string;
  changeRequestId: string | null;
  correlationId: string | null;
  occurredAt: Date;
  entityType: string | null;
  entityId: string | null;
  eventData: Record<string, unknown> | null;
  userId?: string | null;
}

export type EventLogDraft = EventLogFields & {
  envelope?: string;
} & (
    | { eventId: string; id?: string }
    // Historical imports preserve a missing event identity and deduplicate by their fixed row id.
    | { eventId: null; id: string }
  );

export interface LoggedEvent extends EventLogFields {
  id: string;
  eventId: string | null;
  stream: string;
  seq: number;
  userId: string | null;
  createdAt: Date;
}

export interface IEventLog {
  // First write wins by event identity; a retry consumes no stream sequence.
  append(stream: string, event: EventLogDraft): Promise<LoggedEvent>;
  // Events strictly after the caller's sequence cursor, ordered by seq and bounded.
  read(stream: string, fromSeq: number, limit: number): Promise<LoggedEvent[]>;
}

export function streamForEvent(
  event: Pick<EventLogDraft, 'changeRequestId' | 'entityType' | 'entityId'>,
): string {
  return event.changeRequestId !== null && event.changeRequestId !== ''
    ? `cr/${event.changeRequestId}`
    : `platform/${event.entityType ?? 'workflow'}/${event.entityId ?? 'global'}`;
}
