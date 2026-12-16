import { randomUUID } from 'node:crypto';
// The existing event-history reader boundary over the shared durable log. Batched readers
// retain their historical shape; compatibility create writes through the shared append port.

import type { PrismaClient } from '@prisma/client';
import type { WorkflowEventType } from '../../../../change-requests/core/domain/workflow.js';
import { EventLogOrphanError } from '../../../core/domain/errors.js';
import type {
  EventLogCreateInput,
  EventLogEntityType,
  EventLogRow,
} from '../../../core/domain/event-log.js';
import {
  type EventLogDraft,
  type LoggedEvent,
  streamForEvent,
} from '../../../core/ports/EventLog.port.js';
import type { IEventLogRepository } from '../../../core/ports/EventLogRepository.port.js';
import { mapLoggedEvent, PrismaEventLog } from './PrismaEventLog.js';

// Prisma's foreign-key violation. `event_log` has exactly one FK — the
// change request — so any P2003 here means the CR is gone.
function isForeignKeyViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2003'
  );
}

// A row as Prisma returns it — and as `latestOfType`'s SQL names its columns.
interface EventLogDbRow {
  id: string;
  eventId: string | null;
  eventType: string;
  changeRequestId: string | null;
  correlationId: string | null;
  entityType: string | null;
  entityId: string | null;
  eventData: unknown;
  createdAt: Date;
}

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

// Both id columns are uuids: `''` is not one, and Postgres refuses the cast,
// which would fail the consume forever. An absent id is stored as null.
function idOrNull(id: string | null): string | null {
  return id === null || id === '' ? null : id;
}

function mapRow(row: EventLogDbRow): EventLogRow {
  return {
    id: row.id,
    // Only when there is one, so an api-side event's row keeps its shape.
    ...(row.eventId !== null && { eventId: row.eventId }),
    eventType: row.eventType as WorkflowEventType,
    changeRequestId: row.changeRequestId ?? '',
    correlationId: row.correlationId ?? '',
    occurredAt: row.createdAt,
    entityType: (row.entityType ?? 'workflow') as EventLogEntityType,
    entityId: row.entityId,
    eventData: (row.eventData ?? {}) as Record<string, unknown>,
    createdAt: row.createdAt,
  };
}

export class PrismaEventLogRepository implements IEventLogRepository {
  constructor(private readonly prisma: PrismaClient) {}

  // Insert-or-ignore on `event_id` (unique, nullable — NULLs never collide):
  // `createMany` + `skipDuplicates` is Postgres `ON CONFLICT DO NOTHING`, so a
  // retried workflow event is a no-op instead of a P2002.
  async create(input: EventLogCreateInput): Promise<void> {
    try {
      const draft: EventLogDraft = {
        id: randomUUID(),
        eventId: input.eventId,
        eventType: input.eventType,
        changeRequestId: idOrNull(input.changeRequestId),
        correlationId: input.correlationId,
        occurredAt: input.occurredAt,
        entityType: input.entityType,
        entityId: idOrNull(input.entityId),
        eventData: input.eventData,
      };
      await new PrismaEventLog(this.prisma).append(streamForEvent(draft), draft);
    } catch (error) {
      // Without a change request there is no FK to violate, so the error is
      // something else and goes up as it is.
      const changeRequestId = idOrNull(input.changeRequestId);
      if (changeRequestId !== null && isForeignKeyViolation(error)) {
        throw new EventLogOrphanError(changeRequestId);
      }
      throw error;
    }
  }

  async findByCrSince(
    crId: string,
    since: Date,
    limit: number,
    types?: readonly string[],
  ): Promise<EventLogRow[]> {
    const rows = await this.prisma.eventLog.findMany({
      where: {
        changeRequestId: crId,
        createdAt: { gte: since },
        ...(types === undefined ? {} : { eventType: { in: [...types] } }),
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    return rows.map((r) => mapRow(r));
  }

  // `id` is a uuid column: a string that is not one cannot name a row, and Postgres would refuse
  // the cast, so it is answered null without asking.
  async findOneForCr(crId: string, id: string): Promise<EventLogRow | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.eventLog.findFirst({ where: { id, changeRequestId: crId } });
    return row === null ? null : mapRow(row);
  }

  // Rides `@@index([changeRequestId])`; a CR's log is hundreds of rows, so
  // the type filter on top is cheap. No composite index.
  async findByCrAndType(
    crId: string,
    type: WorkflowEventType,
    limit: number,
  ): Promise<EventLogRow[]> {
    const rows = await this.prisma.eventLog.findMany({
      where: { changeRequestId: crId, eventType: type },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    return rows.map((r) => mapRow(r));
  }

  async allForCr(crId: string): Promise<LoggedEvent[]> {
    const rows = await this.prisma.eventLog.findMany({
      where: { changeRequestId: crId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => mapLoggedEvent(row));
  }

  async since(input: {
    types: readonly string[];
    since: Date;
    changeRequestId?: string;
    limit: number;
  }): Promise<LoggedEvent[]> {
    if (input.types.length === 0 || input.limit <= 0) return [];
    const rows = await this.prisma.eventLog.findMany({
      where: {
        eventType: { in: [...input.types] },
        createdAt: { gte: input.since },
        ...(input.changeRequestId === undefined ? {} : { changeRequestId: input.changeRequestId }),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: input.limit,
    });
    return rows.map((row) => mapLoggedEvent(row));
  }

  // One statement for every CR: the rows are numbered per CR, newest first,
  // and only the first `n` kept. Rides `@@index([changeRequestId])` like the
  // read above; a composite `(change_request_id, event_type, created_at DESC)`
  // is added only if the in-flight view's 50-CR contract misses its target
  // (detailed-design-stage3.md, 6a). `id` breaks a tie in `created_at` so the
  // answer is the same on every read.
  async latestOfType(
    crIds: string[],
    types: WorkflowEventType[],
    n: number,
  ): Promise<EventLogRow[]> {
    if (crIds.length === 0 || types.length === 0 || n <= 0) return [];
    const rows = await this.prisma.$queryRaw<EventLogDbRow[]>`
      SELECT id::text AS "id",
             event_id AS "eventId",
             event_type AS "eventType",
             change_request_id::text AS "changeRequestId",
             correlation_id AS "correlationId",
             entity_type AS "entityType",
             entity_id::text AS "entityId",
             event_data AS "eventData",
             created_at AS "createdAt"
      FROM (
        SELECT e.*,
               ROW_NUMBER() OVER (
                 PARTITION BY e.change_request_id
                 ORDER BY e.created_at DESC, e.id DESC
               ) AS nth
        FROM shared.event_log e
        WHERE e.change_request_id = ANY(${crIds}::uuid[])
          AND e.event_type = ANY(${types}::text[])
      ) ranked
      WHERE nth <= ${n}
      ORDER BY change_request_id, created_at DESC, id DESC
    `;
    return rows.map((r) => mapRow(r));
  }
}
