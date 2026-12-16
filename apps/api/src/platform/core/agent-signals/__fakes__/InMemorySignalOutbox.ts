import { randomUUID } from 'node:crypto';

import type {
  EventDeliveryRow,
  IEventDeliveryOutbox,
  IEventDeliveryWriter,
  NewEventDelivery,
} from '../../../../shared/core/ports/EventDelivery.port.js';
// The signal outbox in memory (_plans/change-request-agent-interface.md, 5.3;
// _plans/work-tracking-agent-interface.md, 4.3): the unique cause key, newest-first reads by
// subject, type prefixes and a one-at-a-time relay per lane, as `PrismaSignalOutbox` keeps them.
// `SignalOutbox.contract.ts` holds the two to one behaviour.

import type {
  NewSignal,
  RecentSignalsFilter,
  SignalOutbox,
  SignalRow,
  SignalSubject,
  UnpublishedFilter,
} from '../SignalOutbox.port.js';

const DEFAULT_LANE = '';

export class InMemorySignalOutbox
  implements SignalOutbox, IEventDeliveryOutbox, IEventDeliveryWriter
{
  readonly rows: SignalRow[] = [];
  readonly eventRows: (EventDeliveryRow & { eventId: string; publishedAt: Date | null })[] = [];
  private readonly relaying = new Set<string>();

  write(signal: NewSignal): Promise<SignalRow | null> {
    if (this.rows.some((r) => r.causeKey === signal.causeKey || r.id === signal.id)) {
      return Promise.resolve(null);
    }
    const row: SignalRow = {
      id: signal.id,
      type: signal.type,
      subject: { ...signal.subject },
      changeRequestId: signal.changeRequestId,
      customerId: signal.customerId,
      causeKey: signal.causeKey,
      data: { ...signal.data },
      createdAt: new Date(signal.at),
      publishedAt: null,
      attempts: 0,
      lastError: null,
    };
    this.rows.push(row);
    return Promise.resolve(copy(row));
  }

  newestOf(subject: SignalSubject): Promise<SignalRow | null> {
    const newest = this.newestFirst().find((r) => isSubject(r, subject));
    return Promise.resolve(newest === undefined ? null : copy(newest));
  }

  unpublished(limit: number, filter: UnpublishedFilter = {}): Promise<SignalRow[]> {
    const { typePrefix } = filter;
    return Promise.resolve(
      this.oldestFirst()
        .filter(
          (r) =>
            r.publishedAt === null && (typePrefix === undefined || r.type.startsWith(typePrefix)),
        )
        .slice(0, limit)
        .map((r) => copy(r)),
    );
  }

  markPublished(id: string, at: Date): Promise<void> {
    const row = this.rows.find((r) => r.id === id);
    if (row?.publishedAt === null) row.publishedAt = new Date(at);
    return Promise.resolve();
  }

  markFailed(id: string, error: string): Promise<void> {
    const row = this.rows.find((r) => r.id === id);
    if (row !== undefined) {
      row.attempts += 1;
      row.lastError = error;
    }
    return Promise.resolve();
  }

  recent(filter: RecentSignalsFilter): Promise<SignalRow[]> {
    const { changeRequestId, customerId, subject, types, typePrefix, since, limit } = filter;
    return Promise.resolve(
      this.newestFirst()
        .filter(
          (r) =>
            (changeRequestId === undefined || r.changeRequestId === changeRequestId) &&
            (customerId === undefined || r.customerId === customerId) &&
            (subject === undefined || isSubject(r, subject)) &&
            (types === undefined || types.includes(r.type)) &&
            (typePrefix === undefined || r.type.startsWith(typePrefix)) &&
            (since === undefined || r.createdAt.getTime() >= since.getTime()),
        )
        .slice(0, limit)
        .map((r) => copy(r)),
    );
  }

  async exclusively<T>(relay: () => Promise<T>, lane: string = DEFAULT_LANE): Promise<T | null> {
    if (this.relaying.has(lane)) return null;
    this.relaying.add(lane);
    try {
      return await relay();
    } finally {
      this.relaying.delete(lane);
    }
  }

  writeEventIn(_tx: unknown, event: NewEventDelivery): Promise<void> {
    if (!this.eventRows.some((row) => row.eventId === event.eventId)) {
      this.eventRows.push({
        id: randomUUID(),
        eventId: event.eventId,
        envelope: event.envelope,
        attempts: 0,
        lastError: null,
        publishedAt: null,
      });
    }
    return Promise.resolve();
  }

  pendingEvents(limit: number): Promise<EventDeliveryRow[]> {
    return Promise.resolve(
      this.eventRows
        .filter((row) => row.publishedAt === null)
        .slice(0, limit)
        .map(({ id, envelope, attempts, lastError }) => ({ id, envelope, attempts, lastError })),
    );
  }

  markEventPublished(id: string, at: Date): Promise<void> {
    const row = this.eventRows.find((item) => item.id === id);
    if (row?.publishedAt === null) row.publishedAt = new Date(at);
    return Promise.resolve();
  }

  markEventFailed(id: string, error: string): Promise<void> {
    const row = this.eventRows.find((item) => item.id === id);
    if (row !== undefined) {
      row.attempts += 1;
      row.lastError = error;
    }
    return Promise.resolve();
  }

  exclusivelyEvents<T>(relay: () => Promise<T>): Promise<T | null> {
    return this.exclusively(relay, 'event-delivery');
  }

  // Written order breaks a tie on `createdAt`, as the id does nowhere: the later write is newer.
  private oldestFirst(): SignalRow[] {
    return this.rows
      .map((row, index) => ({ row, index }))
      .toSorted(
        (a, b) => a.row.createdAt.getTime() - b.row.createdAt.getTime() || a.index - b.index,
      )
      .map(({ row }) => row);
  }

  private newestFirst(): SignalRow[] {
    return this.oldestFirst().toReversed();
  }
}

function isSubject(row: SignalRow, subject: SignalSubject): boolean {
  return row.subject.kind === subject.kind && row.subject.id === subject.id;
}

function copy(row: SignalRow): SignalRow {
  return {
    ...row,
    subject: { ...row.subject },
    data: { ...row.data },
    createdAt: new Date(row.createdAt),
    publishedAt: row.publishedAt === null ? null : new Date(row.publishedAt),
  };
}
