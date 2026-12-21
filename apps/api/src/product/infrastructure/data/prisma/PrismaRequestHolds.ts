import type {
  HoldWrite,
  NewRequestHold,
  ReleaseWrite,
  RequestHold,
  RequestHolds,
} from '../../../core/ports/RequestHolds.port.js';
import type { ProductDatabase, ProductTransaction } from './product-write.js';

interface Row {
  customerId: string;
  requestId: string;
  heldBy: string;
  heldAt: Date;
  note: string | null;
  paused: string[];
  holdOpId: string;
  releaseOpId: string | null;
}

function holdOf(row: Row): RequestHold {
  return {
    customerId: row.customerId,
    requestId: row.requestId,
    heldBy: row.heldBy,
    heldAt: row.heldAt,
    note: row.note,
    paused: [...row.paused],
  };
}

async function locked(
  tx: ProductTransaction,
  customerId: string,
  requestId: string,
): Promise<Row | null> {
  const lockKey = `product-request-hold:${customerId}:${requestId}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
  return tx.productRequestHold.findUnique({
    where: { customerId_requestId: { customerId, requestId } },
  });
}

export class PrismaRequestHolds implements RequestHolds {
  constructor(private readonly db: ProductDatabase) {}

  of(customerId: string, requestId: string): Promise<RequestHold | null> {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productRequestHold.findUnique({
        where: { customerId_requestId: { customerId, requestId } },
      });
      return row?.releaseOpId === null ? holdOf(row) : null;
    });
  }

  ofRequests(customerId: string, requestIds: readonly string[]): Promise<RequestHold[]> {
    if (requestIds.length === 0) return Promise.resolve([]);
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productRequestHold.findMany({
        where: { customerId, requestId: { in: [...requestIds] }, releaseOpId: null },
        orderBy: { requestId: 'asc' },
      });
      return rows.map((row) => holdOf(row));
    });
  }

  hold(input: NewRequestHold): Promise<HoldWrite> {
    return this.db.$transaction(async (tx): Promise<HoldWrite> => {
      const row = await locked(tx, input.customerId, input.requestId);
      if (row !== null && row.releaseOpId === null) {
        return {
          outcome: row.holdOpId === input.opId ? 'replayed' : 'already_held',
          hold: holdOf(row),
        };
      }
      if (row?.holdOpId === input.opId) return { outcome: 'replayed', hold: holdOf(row) };
      const fields = {
        heldBy: input.heldBy,
        heldAt: input.heldAt,
        note: input.note,
        paused: [],
        holdOpId: input.opId,
        releasedAt: null,
        releasedBy: null,
        releaseOpId: null,
      };
      const written = await tx.productRequestHold.upsert({
        where: {
          customerId_requestId: { customerId: input.customerId, requestId: input.requestId },
        },
        create: { customerId: input.customerId, requestId: input.requestId, ...fields },
        update: fields,
      });
      return { outcome: 'held', hold: holdOf(written) };
    });
  }

  notePaused(
    customerId: string,
    requestId: string,
    changeRequestIds: readonly string[],
  ): Promise<void> {
    return this.db.$transaction(async (tx) => {
      const row = await locked(tx, customerId, requestId);
      if (row?.releaseOpId !== null) return;
      const paused = [...new Set([...row.paused, ...changeRequestIds])].toSorted((a, b) =>
        a.localeCompare(b),
      );
      await tx.productRequestHold.update({
        where: { customerId_requestId: { customerId, requestId } },
        data: { paused },
      });
    });
  }

  release(
    customerId: string,
    requestId: string,
    release: { readonly opId: string; readonly by: string; readonly at: Date },
  ): Promise<ReleaseWrite> {
    return this.db.$transaction(async (tx): Promise<ReleaseWrite> => {
      const row = await locked(tx, customerId, requestId);
      if (row === null) return { outcome: 'not_held' };
      if (row.releaseOpId !== null) {
        return row.releaseOpId === release.opId
          ? { outcome: 'replayed', hold: holdOf(row) }
          : { outcome: 'not_held' };
      }
      await tx.productRequestHold.update({
        where: { customerId_requestId: { customerId, requestId } },
        data: { releasedAt: release.at, releasedBy: release.by, releaseOpId: release.opId },
      });
      return { outcome: 'released', hold: holdOf(row) };
    });
  }
}
