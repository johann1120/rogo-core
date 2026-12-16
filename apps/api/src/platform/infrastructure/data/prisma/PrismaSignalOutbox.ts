// The signal outbox in Postgres (_plans/change-request-agent-interface.md, 5.3;
// _plans/work-tracking-agent-interface.md, 4.3): `platform.agent_signal_outbox`, one table
// for every agent interface's signals. The unique cause key makes a write of a cause that has a
// row write nothing (`ON CONFLICT DO NOTHING`, one statement); `seq` orders newest-first reads;
// the relay runs under a transaction-scoped advisory lock per lane, so one process publishes a
// lane at a time and a crashed holder frees it with its connection.
//
// `writeIn(tx, signal)` writes the row inside a caller's own transaction, so a store's write and
// its signal commit together (see the port's header); `write` is the same insert on its own.

import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient } from '@prisma/client';

import {
  decodeEventEnvelope,
  presentId,
} from '../../../../shared/core/domain/workflow-event-log.js';
import type {
  EventDeliveryRow,
  IEventDeliveryOutbox,
  IEventDeliveryWriter,
  NewEventDelivery,
} from '../../../../shared/core/ports/EventDelivery.port.js';

import type {
  NewSignal,
  RecentSignalsFilter,
  SignalOutbox,
  SignalRow,
  SignalSubject,
  SignalSubjectKind,
  UnpublishedFilter,
} from '../../../core/agent-signals/SignalOutbox.port.js';

// Long enough for one relay pass: a hundred publishes to Redis.
const RELAY_TIMEOUT_MS = 60_000;
const DEFAULT_LOCK_KEY = 'agent_interface:signal_relay';

interface Row {
  id: string;
  type: string;
  subjectKind: string | null;
  subjectId: string | null;
  changeRequestId: string | null;
  customerId: string | null;
  causeKey: string;
  data: Prisma.JsonValue;
  createdAt: Date;
  publishedAt: Date | null;
  attempts: number;
  lastError: string | null;
}

function toRow(r: Row): SignalRow {
  if (r.subjectKind === null || r.subjectId === null || r.customerId === null) {
    throw new Error('Signal outbox row has no complete subject/customer');
  }
  return {
    id: r.id,
    type: r.type,
    // The table's CHECK holds it to the three kinds.
    subject: { kind: r.subjectKind as SignalSubjectKind, id: r.subjectId },
    changeRequestId: r.changeRequestId,
    customerId: r.customerId,
    causeKey: r.causeKey,
    data: r.data as Record<string, unknown>,
    createdAt: r.createdAt,
    publishedAt: r.publishedAt,
    attempts: r.attempts,
    lastError: r.lastError,
  };
}

const SELECT = {
  id: true,
  type: true,
  subjectKind: true,
  subjectId: true,
  changeRequestId: true,
  customerId: true,
  causeKey: true,
  data: true,
  createdAt: true,
  publishedAt: true,
  attempts: true,
  lastError: true,
} as const;

function subjectWhere(subject: SignalSubject): Prisma.AgentSignalWhereInput {
  return { subjectKind: subject.kind, subjectId: subject.id };
}

function typeWhere(
  types: readonly string[] | undefined,
  typePrefix: string | undefined,
): Prisma.AgentSignalWhereInput {
  if (types === undefined && typePrefix === undefined) return {};
  return {
    type: {
      ...(types !== undefined && { in: [...types] }),
      ...(typePrefix !== undefined && { startsWith: typePrefix }),
    },
  };
}

export async function writeEventDeliveryIn(
  tx: Pick<Prisma.TransactionClient, 'agentSignal'>,
  event: NewEventDelivery,
): Promise<void> {
  const fields = decodeEventEnvelope(event.envelope);
  await tx.agentSignal.createMany({
    data: [
      {
        id: randomUUID(),
        deliveryKind: 'event',
        envelope: event.envelope,
        type: fields[1] ?? 'event',
        changeRequestId: presentId(fields[5]),
        subjectKind: null,
        subjectId: null,
        customerId: null,
        causeKey: `event:${event.eventId}`,
        data: {},
        createdAt: event.at,
      },
    ],
    skipDuplicates: true,
  });
}

export class PrismaSignalOutbox
  implements
    SignalOutbox,
    IEventDeliveryOutbox,
    IEventDeliveryWriter<Pick<Prisma.TransactionClient, 'agentSignal'>>
{
  private readonly lockKey: string;

  // `lockKey`: a contract run takes its own, so the e2e api's relay never holds it.
  constructor(
    private readonly prisma: PrismaClient,
    options: { lockKey?: string } = {},
  ) {
    this.lockKey = options.lockKey ?? DEFAULT_LOCK_KEY;
  }

  write(signal: NewSignal): Promise<SignalRow | null> {
    return this.writeIn(this.prisma, signal);
  }

  // The write inside the caller's transaction: null when a row of the cause (or the id) exists.
  // Under a concurrent uncommitted write of the same cause, the insert waits for it to commit or
  // roll back, so of two transactions one writes the row.
  async writeIn(tx: Prisma.TransactionClient, signal: NewSignal): Promise<SignalRow | null> {
    const { count } = await tx.agentSignal.createMany({
      data: [
        {
          id: signal.id,
          deliveryKind: 'signal',
          type: signal.type,
          subjectKind: signal.subject.kind,
          subjectId: signal.subject.id,
          changeRequestId: signal.changeRequestId,
          customerId: signal.customerId,
          causeKey: signal.causeKey,
          data: signal.data as Prisma.InputJsonObject,
          createdAt: signal.at,
        },
      ],
      skipDuplicates: true,
    });
    if (count === 0) return null;
    const row = await tx.agentSignal.findFirst({
      where: { id: signal.id, deliveryKind: 'signal' },
      select: SELECT,
    });
    return row === null ? null : toRow(row);
  }

  async newestOf(subject: SignalSubject): Promise<SignalRow | null> {
    const row = await this.prisma.agentSignal.findFirst({
      where: { deliveryKind: 'signal', ...subjectWhere(subject) },
      orderBy: { seq: 'desc' },
      select: SELECT,
    });
    return row === null ? null : toRow(row);
  }

  async unpublished(limit: number, filter: UnpublishedFilter = {}): Promise<SignalRow[]> {
    const rows = await this.prisma.agentSignal.findMany({
      where: {
        deliveryKind: 'signal',
        publishedAt: null,
        ...typeWhere(undefined, filter.typePrefix),
      },
      orderBy: { seq: 'asc' },
      take: limit,
      select: SELECT,
    });
    return rows.map((r) => toRow(r));
  }

  async markPublished(id: string, at: Date): Promise<void> {
    await this.prisma.agentSignal.updateMany({
      where: { id, deliveryKind: 'signal', publishedAt: null },
      data: { publishedAt: at },
    });
  }

  async markFailed(id: string, error: string): Promise<void> {
    await this.prisma.agentSignal.updateMany({
      where: { id, deliveryKind: 'signal' },
      data: { attempts: { increment: 1 }, lastError: error },
    });
  }

  async recent(filter: RecentSignalsFilter): Promise<SignalRow[]> {
    const { changeRequestId, customerId, subject, types, typePrefix, since, limit } = filter;
    const rows = await this.prisma.agentSignal.findMany({
      where: {
        deliveryKind: 'signal',
        ...(changeRequestId !== undefined && { changeRequestId }),
        ...(customerId !== undefined && { customerId }),
        ...(subject !== undefined && subjectWhere(subject)),
        ...typeWhere(types, typePrefix),
        ...(since !== undefined && { createdAt: { gte: since } }),
      },
      orderBy: { seq: 'desc' },
      take: limit,
      select: SELECT,
    });
    return rows.map((r) => toRow(r));
  }

  writeEventIn(
    tx: Pick<Prisma.TransactionClient, 'agentSignal'>,
    event: NewEventDelivery,
  ): Promise<void> {
    return writeEventDeliveryIn(tx, event);
  }

  async pendingEvents(limit: number): Promise<EventDeliveryRow[]> {
    const rows = await this.prisma.agentSignal.findMany({
      where: { deliveryKind: 'event', publishedAt: null },
      orderBy: { seq: 'asc' },
      take: limit,
      select: { id: true, envelope: true, attempts: true, lastError: true },
    });
    return rows.map((row) => {
      if (row.envelope === null) throw new Error('Event delivery envelope is missing');
      return { ...row, envelope: row.envelope };
    });
  }

  async markEventPublished(id: string, at: Date): Promise<void> {
    await this.prisma.agentSignal.updateMany({
      where: { id, deliveryKind: 'event', publishedAt: null },
      data: { publishedAt: at },
    });
  }

  async markEventFailed(id: string, error: string): Promise<void> {
    await this.prisma.agentSignal.updateMany({
      where: { id, deliveryKind: 'event' },
      data: { attempts: { increment: 1 }, lastError: error },
    });
  }

  exclusivelyEvents<T>(relay: () => Promise<T>): Promise<T | null> {
    return this.exclusively(relay, 'event-delivery');
  }

  // The lane's lock key: the bare key for the default lane, as before lanes existed, so a relay
  // of an older process and a newer one still exclude each other.
  async exclusively<T>(relay: () => Promise<T>, lane?: string): Promise<T | null> {
    const key = lane === undefined ? this.lockKey : `${this.lockKey}:${lane}`;
    return this.prisma.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS locked`;
        if (row?.locked !== true) return null;
        return relay();
      },
      { timeout: RELAY_TIMEOUT_MS, maxWait: RELAY_TIMEOUT_MS },
    );
  }
}
