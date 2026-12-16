import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  type EventLogDraft,
  type LoggedEvent,
  streamForEvent,
} from '../../src/shared/core/ports/EventLog.port.js';
import { appendEventIn } from '../../src/shared/infrastructure/data/prisma/PrismaEventLog.js';

interface EventFixture {
  id?: string;
  eventId?: string | null;
  eventType: string;
  changeRequestId?: string | null;
  correlationId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  userId?: string | null;
  eventData?: Record<string, unknown> | null;
  createdAt?: Date;
}

// Fixtures use the same stream allocator as production. Omitting the event identity preserves
// the historical null, with a fixed row id for idempotency, and never publishes transport.
export async function eventLogFixture(
  db: PrismaClient | Prisma.TransactionClient,
  input: EventFixture,
): Promise<LoggedEvent> {
  const draft: EventLogDraft = {
    id: input.id ?? randomUUID(),
    eventId: input.eventId ?? null,
    eventType: input.eventType,
    changeRequestId: input.changeRequestId ?? null,
    correlationId: input.correlationId ?? null,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    userId: input.userId ?? null,
    eventData: input.eventData ?? null,
    occurredAt: input.createdAt ?? new Date(),
  };
  if ('$transaction' in db)
    return db.$transaction((tx) => appendEventIn(tx, streamForEvent(draft), draft));
  return appendEventIn(db, streamForEvent(draft), draft);
}

export async function eventLogFixtures(
  db: PrismaClient,
  inputs: readonly EventFixture[],
): Promise<void> {
  await db.$transaction(
    async (tx) => {
      for (const input of inputs) await eventLogFixture(tx, input);
    },
    { timeout: 30_000 },
  );
}
