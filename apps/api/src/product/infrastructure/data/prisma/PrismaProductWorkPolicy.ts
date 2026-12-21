import {
  changedPolicy,
  manualPolicy,
  type ProductWorkPolicy,
  type WorkMode,
  type WorkPolicy,
  type WorkPolicyChange,
  type WorkPolicyMode,
  type WorkPolicyWrite,
} from '../../../core/ports/ProductWorkPolicy.port.js';
import type { ProductDatabase, ProductTransaction } from './product-write.js';

interface Row {
  customerId: string;
  productId: string;
  accept: string;
  start: string;
  release: string;
  acceptSetBy: string | null;
  startSetBy: string | null;
  releaseSetBy: string | null;
  acceptSetAt: Date | null;
  startSetAt: Date | null;
  releaseSetAt: Date | null;
  version: number;
  changedAt: Date;
}

const modeOf = (value: string): WorkMode => (value === 'auto' ? 'auto' : 'manual');

function policyOf(row: Row): WorkPolicy {
  return {
    customerId: row.customerId,
    productId: row.productId,
    accept: modeOf(row.accept),
    start: modeOf(row.start),
    release: modeOf(row.release),
    acceptSetBy: row.acceptSetBy,
    startSetBy: row.startSetBy,
    releaseSetBy: row.releaseSetBy,
    acceptSetAt: row.acceptSetAt,
    startSetAt: row.startSetAt,
    releaseSetAt: row.releaseSetAt,
    version: row.version,
    updatedAt: row.changedAt,
  };
}

async function read(
  tx: ProductTransaction,
  customerId: string,
  productId: string,
): Promise<WorkPolicy> {
  const row = await tx.productWorkPolicy.findUnique({
    where: { customerId_productId: { customerId, productId } },
  });
  return row === null ? manualPolicy(customerId, productId) : policyOf(row);
}

export class PrismaProductWorkPolicy implements ProductWorkPolicy {
  constructor(private readonly db: ProductDatabase) {}

  of(customerId: string, productId: string): Promise<WorkPolicy> {
    return this.db.$transaction((tx) => read(tx, customerId, productId));
  }

  withAuto(mode: WorkPolicyMode): Promise<WorkPolicy[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productWorkPolicy.findMany({
        where: { [mode]: 'auto' },
        orderBy: { productId: 'asc' },
      });
      return rows.map((row) => policyOf(row));
    });
  }

  set(change: WorkPolicyChange): Promise<WorkPolicyWrite> {
    const lockKey = `product-work-policy:${change.customerId}:${change.productId}`;
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
      const current = await read(tx, change.customerId, change.productId);
      if (current.version !== change.version) return { outcome: 'stale', policy: current };
      const next = changedPolicy(current, change);
      const { customerId, productId, updatedAt, ...fields } = next;
      const data = { ...fields, changedAt: updatedAt ?? change.at };
      await tx.productWorkPolicy.upsert({
        where: { customerId_productId: { customerId, productId } },
        create: { customerId, productId, ...data },
        update: data,
      });
      return { outcome: 'written', policy: next };
    });
  }
}
