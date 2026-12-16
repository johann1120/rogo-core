import { randomUUID } from 'node:crypto';

import { Prisma, type PrismaClient } from '@prisma/client';

import { writeEventDeliveryIn } from '../../../../platform/infrastructure/data/prisma/PrismaSignalOutbox.js';
import { EventLogOrphanError } from '../../../core/domain/errors.js';
import type { IEventDeliveryWriter } from '../../../core/ports/EventDelivery.port.js';
import type { EventLogDraft, IEventLog, LoggedEvent } from '../../../core/ports/EventLog.port.js';

export type EventLogTx = Pick<
  Prisma.TransactionClient,
  'eventLog' | '$queryRaw' | '$executeRaw' | 'agentSignal'
>;
const DEFAULT_DELIVERIES: IEventDeliveryWriter<EventLogTx> = { writeEventIn: writeEventDeliveryIn };
const APPEND_ATTEMPTS = 5;

type EventRow = Prisma.EventLogGetPayload<Record<string, never>>;

export function mapLoggedEvent(row: EventRow): LoggedEvent {
  return {
    id: row.id,
    eventId: row.eventId,
    stream: row.stream,
    seq: row.seq,
    eventType: row.eventType,
    changeRequestId: row.changeRequestId,
    correlationId: row.correlationId,
    occurredAt: row.createdAt,
    createdAt: row.createdAt,
    entityType: row.entityType,
    entityId: row.entityId,
    userId: row.userId,
    eventData: row.eventData as Record<string, unknown> | null,
  };
}

export async function findByEventIdIn(
  tx: Pick<EventLogTx, 'eventLog'>,
  eventId: string,
): Promise<LoggedEvent | null> {
  const row = await tx.eventLog.findUnique({ where: { eventId } });
  return row === null ? null : mapLoggedEvent(row);
}

async function existingIn(tx: EventLogTx, event: EventLogDraft): Promise<LoggedEvent | null> {
  const row = await tx.eventLog.findUnique({
    where: event.eventId === null ? { id: event.id } : { eventId: event.eventId },
  });
  return row === null ? null : mapLoggedEvent(row);
}

// Caller-owned transactions retain their own retry boundary. In particular projection writes
// lock the CR before this stream counter, and must retry their whole transaction on 40001.
export async function appendEventIn(
  tx: EventLogTx,
  stream: string,
  event: EventLogDraft,
  deliveries: IEventDeliveryWriter<EventLogTx> = DEFAULT_DELIVERIES,
): Promise<LoggedEvent> {
  // Use the same owner-before-counter order as the projector. Its existing FOR UPDATE is
  // compatible within this transaction; standalone appends need the FK's KEY SHARE first.
  if (event.changeRequestId !== null && event.changeRequestId !== '') {
    const owners = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM change_requests.change_requests
      WHERE id = ${event.changeRequestId}::uuid FOR KEY SHARE`;
    if (owners.length === 0) throw new EventLogOrphanError(event.changeRequestId);
  }
  const saved = (await existingIn(tx, event)) ?? (await insertEventIn(tx, stream, event));
  if (event.envelope !== undefined) {
    const eventId = saved.eventId ?? `legacy:${saved.id}`;
    await deliveries.writeEventIn(tx, { eventId, envelope: event.envelope, at: saved.createdAt });
  }
  return saved;
}

async function insertEventIn(
  tx: EventLogTx,
  stream: string,
  event: EventLogDraft,
): Promise<LoggedEvent> {
  await tx.$executeRaw`INSERT INTO shared.event_log_streams (stream, seq) VALUES (${stream}, 0)
    ON CONFLICT (stream) DO NOTHING`;
  const [counter] = await tx.$queryRaw<{ seq: number }[]>`
    SELECT seq FROM shared.event_log_streams WHERE stream = ${stream} FOR UPDATE`;
  if (counter === undefined) throw new Error('Event stream counter is missing');
  // Another writer of this stream may have committed the same id while this one waited.
  const existing = await existingIn(tx, event);
  if (existing !== null) return existing;
  const next = counter.seq + 1;
  const inserted = await tx.eventLog.createMany({
    data: [
      {
        id: event.id ?? randomUUID(),
        eventId: event.eventId,
        stream,
        seq: next,
        eventType: event.eventType,
        changeRequestId: event.changeRequestId === '' ? null : event.changeRequestId,
        correlationId: event.correlationId,
        createdAt: event.occurredAt,
        entityType: event.entityType,
        entityId: event.entityId === '' ? null : event.entityId,
        eventData:
          event.eventData === null ? Prisma.DbNull : (event.eventData as Prisma.InputJsonObject),
        userId: event.userId ?? null,
      },
    ],
    skipDuplicates: true,
  });
  // A global event id can race from another stream. Only the winning insert advances its
  // counter; the loser reads that committed event without leaving a sequence gap.
  if (inserted.count > 0)
    await tx.$executeRaw`
    UPDATE shared.event_log_streams SET seq = ${next} WHERE stream = ${stream}`;
  const saved = await existingIn(tx, event);
  if (saved === null) throw new Error('Event append conflicted without a stored identity');
  return saved;
}

export class PrismaEventLog implements IEventLog {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly deliveries: IEventDeliveryWriter<EventLogTx> = DEFAULT_DELIVERIES,
  ) {}

  append(stream: string, event: EventLogDraft): Promise<LoggedEvent> {
    return retryEventLogTransaction(() =>
      this.prisma.$transaction((tx) => this.appendIn(tx, stream, event), {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      }),
    );
  }

  appendIn(tx: EventLogTx, stream: string, event: EventLogDraft): Promise<LoggedEvent> {
    return appendEventIn(tx, stream, event, this.deliveries);
  }

  async read(stream: string, fromSeq: number, limit: number): Promise<LoggedEvent[]> {
    if (limit <= 0) return [];
    const rows = await this.prisma.eventLog.findMany({
      where: { stream, seq: { gt: fromSeq } },
      orderBy: { seq: 'asc' },
      take: limit,
    });
    return rows.map((row) => mapLoggedEvent(row));
  }
}

// Shared with transactional event writers: a retry reruns every owner mutation, not a fragment
// of an already-aborted PostgreSQL transaction. Other failures always propagate.
export async function retryEventLogTransaction<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= APPEND_ATTEMPTS || !serializationFailure(error)) throw error;
    }
  }
}

function serializationFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const record = error as {
    code?: unknown;
    originalCode?: unknown;
    kind?: unknown;
    message?: unknown;
    cause?: unknown;
    meta?: unknown;
    driverAdapterError?: unknown;
    originalError?: unknown;
  };
  if (
    record.code === 'P2034' ||
    record.code === '40001' ||
    record.code === '40P01' ||
    record.originalCode === '40001' ||
    record.originalCode === '40P01'
  )
    return true;
  if (record.kind === 'TransactionWriteConflict') return true;
  if (
    typeof record.message === 'string' &&
    /could not serialize|serialization failure|deadlock detected|\b40001\b|\b40P01\b/i.test(
      record.message,
    )
  )
    return true;
  return (
    serializationFailure(record.cause) ||
    serializationFailure(record.meta) ||
    serializationFailure(record.driverAdapterError) ||
    serializationFailure(record.originalError)
  );
}
