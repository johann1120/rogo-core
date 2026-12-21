import type { ProductTicketWorkLink } from '@prisma/client';
import { z } from 'zod';
import type {
  LinkMutation,
  ReservationLimit,
  TicketWorkLink,
  TicketWorkLinks,
} from '../../../core/ports/TicketWorkLinks.port.js';
import { reservationRow } from '../../../core/ports/TicketWorkLinks.port.js';
import type { ProductDatabase, ProductTransaction } from './product-write.js';

const decision = z.enum(['pending', 'accepted', 'declined']).nullable();
function link(row: ProductTicketWorkLink): TicketWorkLink {
  return { ...row, decision: decision.parse(row.decision) };
}

function count(tx: ProductTransaction, connectionId: string, since: Date) {
  return tx.productTicketWorkLink.count({ where: { connectionId, createdAt: { gte: since } } });
}

const oldest = { createdAt: 'asc' } as const;
export class PrismaTicketWorkLinks implements TicketWorkLinks {
  constructor(private readonly db: ProductDatabase) {}
  get(connectionId: string, key: string) {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productTicketWorkLink.findUnique({
        where: { connectionId_key: { connectionId, key } },
      });
      return row ? link(row) : null;
    });
  }
  byProposal(proposalId: string) {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productTicketWorkLink.findFirst({
        where: { proposalId },
        orderBy: oldest,
      });
      return row ? link(row) : null;
    });
  }
  private list(where: { workItemId: string } | { connectionId: string; open: true }) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productTicketWorkLink.findMany({ where, orderBy: oldest });
      return rows.map((row) => link(row));
    });
  }
  byWorkItem(workItemId: string) {
    return this.list({ workItemId });
  }
  open(connectionId: string) {
    return this.list({ connectionId, open: true });
  }
  createdSince(connectionId: string, at: Date) {
    return this.db.$transaction((tx) => count(tx, connectionId, at));
  }
  change(connectionId: string, key: string, mutate: LinkMutation, limit?: ReservationLimit) {
    return this.db.$transaction(
      async (tx) => {
        const scope = `product:ticket-work:${connectionId}`;
        if (limit)
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))::text`;
        const rowLock = `${scope}:${key}`;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${rowLock}, 0))::text`;
        const where = { connectionId_key: { connectionId, key } };
        const row = await tx.productTicketWorkLink.findUnique({ where });
        if (!row && limit && (await count(tx, connectionId, limit.since)) >= limit.max) return null;
        const current = row ? link(row) : null;
        const next = await mutate(current);
        if (!next) return current;
        const data = reservationRow(connectionId, key, current, next);
        return link(await tx.productTicketWorkLink.upsert({ where, create: data, update: data }));
      },
      { timeout: 120_000 },
    );
  }
}
