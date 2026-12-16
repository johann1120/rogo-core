import type { WorkflowEventType } from '../../../../change-requests/core/domain/workflow.js';
import type { EventLogCreateInput, EventLogRow } from '../../domain/event-log.js';
import { type LoggedEvent, streamForEvent } from '../EventLog.port.js';
import type { IEventLogRepository } from '../EventLogRepository.port.js';

import { fakeUuid, type InMemoryStore } from './store.js';

export class FakeEventLogRepository implements IEventLogRepository {
  // Mirrors the unique `event_log.event_id`: a second create with the same
  // id is dropped, like the Prisma adapter's insert-or-ignore.
  private readonly seenEventIds = new Set<string>();

  constructor(private readonly store: InMemoryStore) {}

  async create(input: EventLogCreateInput): Promise<void> {
    if (input.eventId !== null) {
      if (this.seenEventIds.has(input.eventId)) return;
      this.seenEventIds.add(input.eventId);
    }
    this.store.eventLog.push({
      id: fakeUuid(),
      ...(input.eventId !== null && { eventId: input.eventId }),
      eventType: input.eventType,
      // As the Prisma adapter reads a stored null back.
      changeRequestId: input.changeRequestId ?? '',
      correlationId: input.correlationId,
      occurredAt: input.occurredAt,
      entityType: input.entityType,
      entityId: input.entityId,
      eventData: input.eventData,
      createdAt: new Date(input.occurredAt),
    });
  }

  async findByCrSince(
    crId: string,
    since: Date,
    limit: number,
    types?: readonly string[],
  ): Promise<EventLogRow[]> {
    return this.store.eventLog
      .filter(
        (row) =>
          row.changeRequestId === crId &&
          row.occurredAt >= since &&
          (types === undefined || types.includes(row.eventType)),
      )
      .toSorted((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
      .slice(0, limit);
  }

  async findOneForCr(crId: string, id: string): Promise<EventLogRow | null> {
    return this.store.eventLog.find((row) => row.id === id && row.changeRequestId === crId) ?? null;
  }

  async findByCrAndType(
    crId: string,
    type: WorkflowEventType,
    limit: number,
  ): Promise<EventLogRow[]> {
    return this.store.eventLog
      .filter((row) => row.changeRequestId === crId && row.eventType === type)
      .toSorted((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
      .slice(0, limit);
  }

  allForCr(crId: string): Promise<LoggedEvent[]> {
    return Promise.resolve(
      this.loggedRows()
        .filter((row) => row.changeRequestId === crId)
        .toSorted(byTime),
    );
  }

  since(input: {
    types: readonly string[];
    since: Date;
    changeRequestId?: string;
    limit: number;
  }): Promise<LoggedEvent[]> {
    const wanted = new Set(input.types);
    return Promise.resolve(
      this.loggedRows()
        .filter(
          (row) =>
            wanted.has(row.eventType) &&
            row.createdAt >= input.since &&
            (input.changeRequestId === undefined || row.changeRequestId === input.changeRequestId),
        )
        .toSorted(byTime)
        .slice(0, Math.max(0, input.limit)),
    );
  }

  private loggedRows(): LoggedEvent[] {
    const counters = new Map<string, number>();
    return this.store.eventLog.map((row) => {
      const stream = streamForEvent({
        changeRequestId: row.changeRequestId,
        entityType: row.entityType,
        entityId: row.entityId,
      });
      const seq = (counters.get(stream) ?? 0) + 1;
      counters.set(stream, seq);
      return {
        ...row,
        eventId: row.eventId ?? null,
        changeRequestId: row.changeRequestId || null,
        stream,
        seq,
        userId: null,
        eventData: structuredClone(row.eventData),
      };
    });
  }

  async latestOfType(
    crIds: string[],
    types: WorkflowEventType[],
    n: number,
  ): Promise<EventLogRow[]> {
    const wanted = new Set(types);
    return crIds.flatMap((crId) =>
      this.store.eventLog
        .filter((row) => row.changeRequestId === crId && wanted.has(row.eventType))
        .toSorted((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
        .slice(0, Math.max(0, n)),
    );
  }
}

function byTime(a: LoggedEvent, b: LoggedEvent): number {
  const time = a.createdAt.getTime() - b.createdAt.getTime();
  return time || (a.id < b.id ? -1 : Number(a.id > b.id));
}
