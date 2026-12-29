// Plan filings in `product.plan_filings` (_plans/plans-in-rogo-work-units.md, 5.6): reserved under
// the customer's product lock — the one every product command takes — so two filings of one plan
// never both reserve, and completed once.

import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import type {
  CurrentPlanFilingRecord,
  IPlanFilingStore,
  PlanFiled,
  PlanFilingKey,
  PlanFilingRecord,
} from '../../../core/ports/PlanFilingStore.port.js';
import { ProductError } from '../../../core/subjects/errors.js';
import type { ProductDatabase, ProductTransaction } from './product-write.js';

const filedSchema = z.object({
  formatVersion: z.literal(2),
  areas: z.array(z.object({ ref: z.string(), areaId: z.string(), created: z.boolean() })),
  workItems: z.array(
    z.object({ ref: z.string(), workItemId: z.string(), created: z.boolean().default(true) }),
  ),
  dependencies: z.array(
    z.object({ later: z.string(), earlier: z.string(), note: z.string().nullable() }),
  ),
});

interface Row {
  formatVersion: number;
  id: string;
  customerId: string;
  repositoryId: string;
  planPath: string;
  digest: string;
  checkId: string;
  by: string;
  status: string;
  filed: Prisma.JsonValue;
  createdAt: Date;
  filedAt: Date | null;
}

function recordOf(row: Row): PlanFilingRecord {
  const identity = {
    id: row.id,
    customerId: row.customerId,
    repositoryId: row.repositoryId,
    planPath: row.planPath,
    digest: row.digest,
    checkId: row.checkId,
    by: row.by,
    status: row.status === 'filed' ? ('filed' as const) : ('filing' as const),
    createdAt: row.createdAt.toISOString(),
    filedAt: row.filedAt?.toISOString() ?? null,
  };
  if (row.formatVersion === 1) return { ...identity, formatVersion: 1, filed: row.filed };
  if (row.formatVersion !== 2)
    throw new Error(`Unsupported plan filing format ${String(row.formatVersion)}`);
  return {
    ...identity,
    formatVersion: 2,
    filed: row.filed === null ? null : filedSchema.parse(row.filed),
  };
}
function currentRecordOf(row: Row): CurrentPlanFilingRecord {
  const record = recordOf(row);
  if (record.formatVersion !== 2)
    throw new ProductError(
      'PLAN_CHANGED',
      'Finish this legacy filing with the retained pre-cutover build',
    );
  return record;
}

const whereKey = (key: PlanFilingKey) => ({
  customerId_repositoryId_planPath_digest: {
    customerId: key.customerId,
    repositoryId: key.repositoryId,
    planPath: key.planPath,
    digest: key.digest,
  },
});

// The customer's product lock (`product-write.ts` takes the same key).
async function lockCustomer(tx: ProductTransaction, customerId: string): Promise<void> {
  const lockKey = `product:${customerId}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
}

export class PrismaPlanFilingStore implements IPlanFilingStore {
  constructor(private readonly db: ProductDatabase) {}

  async reserve(
    input: PlanFilingKey & { checkId: string; by: string },
  ): Promise<{ filing: CurrentPlanFilingRecord; reserved: boolean }> {
    return this.db.$transaction(async (tx) => {
      await lockCustomer(tx, input.customerId);
      const legacy = await tx.productPlanFiling.findMany({
        where: { customerId: input.customerId, formatVersion: 1, status: 'filing' },
      });
      if (legacy.length > 0)
        throw new ProductError(
          'PLAN_CHANGED',
          'Finish legacy filing reservations with the retained pre-cutover build before filing new plans',
          { filings: legacy.map((row) => row.id) },
        );
      const kept = await tx.productPlanFiling.findUnique({ where: whereKey(input) });
      if (kept !== null) return { filing: currentRecordOf(kept), reserved: false };
      const row = await tx.productPlanFiling.create({
        data: {
          formatVersion: 2,
          customerId: input.customerId,
          repositoryId: input.repositoryId,
          planPath: input.planPath,
          digest: input.digest,
          checkId: input.checkId,
          by: input.by,
          status: 'filing',
        },
      });
      return { filing: currentRecordOf(row), reserved: true };
    });
  }

  async complete(
    customerId: string,
    filingId: string,
    filed: PlanFiled,
  ): Promise<{ filing: CurrentPlanFilingRecord; completed: boolean }> {
    return this.db.$transaction(async (tx) => {
      await lockCustomer(tx, customerId);
      const row = await tx.productPlanFiling.findFirst({ where: { id: filingId, customerId } });
      if (row === null) throw new Error(`no filing ${filingId} of customer ${customerId}`);
      if (row.formatVersion !== 2)
        throw new ProductError(
          'PLAN_CHANGED',
          'Finish this legacy filing with the retained pre-cutover build',
        );
      if (row.status === 'filed') return { filing: currentRecordOf(row), completed: false };
      const done = await tx.productPlanFiling.update({
        where: { id: filingId },
        data: {
          status: 'filed',
          filed: filed as unknown as Prisma.InputJsonValue,
          filedAt: new Date(),
        },
      });
      return { filing: currentRecordOf(done), completed: true };
    });
  }

  async unfinished(customerId?: string): Promise<PlanFilingRecord[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productPlanFiling.findMany({
        where: { status: 'filing', ...(customerId === undefined ? {} : { customerId }) },
        orderBy: { createdAt: 'asc' },
      });
      return rows.map((row) => recordOf(row));
    });
  }

  async ofPlan(
    customerId: string,
    repositoryId: string,
    planPath: string,
  ): Promise<PlanFilingRecord[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productPlanFiling.findMany({
        where: { customerId, repositoryId, planPath },
        orderBy: { createdAt: 'asc' },
      });
      return rows.map((row) => recordOf(row));
    });
  }
}
