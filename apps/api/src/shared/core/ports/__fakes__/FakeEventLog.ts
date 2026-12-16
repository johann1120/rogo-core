import { randomUUID } from 'node:crypto';

import type { EventLogDraft, IEventLog, LoggedEvent } from '../EventLog.port.js';

export class FakeEventLog implements IEventLog {
  private readonly rows: LoggedEvent[] = [];
  // An opaque delivery projection, separate from history. A duplicate keeps its first envelope.
  readonly envelopes = new Map<string, string>();

  append(stream: string, event: EventLogDraft): Promise<LoggedEvent> {
    const saved = this.rows.find((row) =>
      event.eventId === null ? row.id === event.id : row.eventId === event.eventId,
    );
    if (saved !== undefined) {
      this.queue(saved, event);
      return Promise.resolve(copy(saved));
    }
    const id = event.id ?? randomUUID();
    if (this.rows.some((row) => row.id === id))
      return Promise.reject(new Error('Event row identity already exists'));
    const seq = this.rows.filter((row) => row.stream === stream).length + 1;
    const row: LoggedEvent = {
      id,
      eventId: event.eventId,
      stream,
      seq,
      eventType: event.eventType,
      changeRequestId: event.changeRequestId === '' ? null : event.changeRequestId,
      correlationId: event.correlationId,
      occurredAt: new Date(event.occurredAt),
      createdAt: new Date(event.occurredAt),
      entityType: event.entityType,
      entityId: event.entityId === '' ? null : event.entityId,
      userId: event.userId ?? null,
      eventData: structuredClone(event.eventData),
    };
    this.rows.push(row);
    this.queue(row, event);
    return Promise.resolve(copy(row));
  }

  read(stream: string, fromSeq: number, limit: number): Promise<LoggedEvent[]> {
    return Promise.resolve(
      this.rows
        .filter((row) => row.stream === stream && row.seq > fromSeq)
        .slice(0, Math.max(0, limit))
        .map((row) => copy(row)),
    );
  }

  private queue(row: LoggedEvent, event: EventLogDraft): void {
    if (event.envelope === undefined) return;
    const id = row.eventId ?? `legacy:${row.id}`;
    if (!this.envelopes.has(id)) this.envelopes.set(id, event.envelope);
  }
}

function copy(event: LoggedEvent): LoggedEvent {
  return {
    ...event,
    occurredAt: new Date(event.occurredAt),
    createdAt: new Date(event.createdAt),
    eventData: structuredClone(event.eventData),
  };
}
