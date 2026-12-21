import type {
  TicketTriageFailure,
  TicketTriageFailures,
} from '../../../core/ports/TicketTriageFailures.port.js';
import type { ProductDatabase } from './product-write.js';

const oldestFirst = { firstFailedAt: 'asc' } as const;

function failureOf(row: TicketTriageFailure): TicketTriageFailure {
  return {
    connectionId: row.connectionId,
    ticketId: row.ticketId,
    attempts: row.attempts,
    lastFailure: row.lastFailure,
    firstFailedAt: row.firstFailedAt,
    lastFailedAt: row.lastFailedAt,
    givenUpAt: row.givenUpAt,
    labelWritten: row.labelWritten,
  };
}

export class PrismaTicketTriageFailures implements TicketTriageFailures {
  constructor(private readonly db: ProductDatabase) {}

  list(connectionId: string): Promise<TicketTriageFailure[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productTicketTriageFailure.findMany({
        where: { connectionId },
        orderBy: oldestFirst,
      });
      return rows.map((row) => failureOf(row));
    });
  }

  givenUp(): Promise<TicketTriageFailure[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productTicketTriageFailure.findMany({
        where: { givenUpAt: { not: null } },
        orderBy: oldestFirst,
      });
      return rows.map((row) => failureOf(row));
    });
  }

  save(failure: TicketTriageFailure): Promise<void> {
    const { connectionId, ticketId, ...fields } = failureOf(failure);
    return this.db.$transaction(async (tx) => {
      await tx.productTicketTriageFailure.upsert({
        where: { connectionId_ticketId: { connectionId, ticketId } },
        create: { connectionId, ticketId, ...fields },
        update: fields,
      });
    });
  }

  clear(connectionId: string, ticketId: string): Promise<void> {
    return this.db.$transaction(async (tx) => {
      await tx.productTicketTriageFailure.deleteMany({ where: { connectionId, ticketId } });
    });
  }
}
