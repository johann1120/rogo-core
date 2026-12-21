import type { Prisma } from '@prisma/client';
import type { TicketTriageStore } from '../../../core/ports/TicketTriageStore.port.js';
import {
  doneCandidatesOf,
  hasOpenRound,
  pendingCompletion,
  type TicketTriageRecord,
  type TriageDocument,
} from '../../../core/tickets/triage-record.js';
import type { ProductDatabase, ProductTransaction } from './product-write.js';
import { documentSchema, storedOf } from './triage-document.js';

interface Row {
  connectionId: string;
  ticketId: string;
  doc: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
}

function recordOf(row: Row): TicketTriageRecord {
  return {
    ...documentSchema.parse(row.doc),
    connectionId: row.connectionId,
    ticketId: row.ticketId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function columnsOf(document: TriageDocument) {
  return {
    state: document.state,
    donePending: pendingCompletion(document) !== null,
    openRound: hasOpenRound(document),
    doc: storedOf(document),
  };
}

const oldestFirst = { createdAt: 'asc' } as const;

export class PrismaTicketTriageStore implements TicketTriageStore {
  constructor(private readonly db: ProductDatabase) {}

  private read<T>(query: (tx: ProductTransaction) => Promise<T>): Promise<T> {
    return this.db.$transaction(query);
  }

  get(connectionId: string, ticketId: string): Promise<TicketTriageRecord | null> {
    return this.read(async (tx) => {
      const row = await tx.productTicketTriage.findUnique({
        where: { connectionId_ticketId: { connectionId, ticketId } },
      });
      return row === null ? null : recordOf(row);
    });
  }

  doneCandidates(connectionId: string) {
    return this.read(async (tx) => {
      const rows = await tx.productTicketTriage.findMany({
        where: { connectionId, donePending: true },
        orderBy: oldestFirst,
      });
      return doneCandidatesOf(rows.map((row) => recordOf(row)));
    });
  }
  unfinished(connectionId: string): Promise<TicketTriageRecord[]> {
    return this.read(async (tx) => {
      const rows = await tx.productTicketTriage.findMany({
        where: { connectionId, state: 'planned' },
        orderBy: oldestFirst,
      });
      return rows.map((row) => recordOf(row));
    });
  }

  awaitingReply(connectionId: string): Promise<TicketTriageRecord[]> {
    return this.read(async (tx) => {
      const rows = await tx.productTicketTriage.findMany({
        where: { connectionId, openRound: true },
        orderBy: oldestFirst,
      });
      return rows.map((row) => recordOf(row));
    });
  }

  change(
    connectionId: string,
    ticketId: string,
    mutate: (current: TicketTriageRecord | null) => TriageDocument | null,
  ): Promise<TicketTriageRecord | null> {
    const lockKey = `product:ticket-triage:${connectionId}:${ticketId}`;
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
      const key = { connectionId_ticketId: { connectionId, ticketId } };
      const row = await tx.productTicketTriage.findUnique({ where: key });
      const current = row === null ? null : recordOf(row);
      const next = mutate(current);
      if (next === null) return current;
      const columns = columnsOf(next);
      const written = await tx.productTicketTriage.upsert({
        where: key,
        create: { connectionId, ticketId, ...columns },
        update: columns,
      });
      return recordOf(written);
    });
  }
}
