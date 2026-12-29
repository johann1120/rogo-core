// Plan checks in `product.plan_checks` (_plans/plans-in-rogo-work-units.md, 4.3): one row per key,
// its unique index the "kept once" rule — a keep that loses the race reads the row that won.

import type { Prisma } from '@prisma/client';
import {
  type PlanFitResult,
  type PlanGrid,
  type PlanProblem,
  planFitResultSchema,
  planGridSchema,
  planProblemSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';

import type {
  CurrentPlanCheckRecord,
  IPlanCheckStore,
  PlanCheckKeep,
  PlanCheckKey,
  PlanCheckOwner,
  PlanCheckRecord,
} from '../../../core/ports/PlanCheckStore.port.js';
import { ProductError } from '../../../core/subjects/errors.js';
import type { PlanEdge } from '../../../core/work/plan-grid-rules.js';
import type { ProductDatabase } from './product-write.js';

const edgesSchema = z.array(
  z.object({
    later: z.string(),
    earlier: z.union([z.object({ ref: z.string() }), z.object({ workItemId: z.string() })]),
    why: z.string(),
  }),
);
const resultSchema = z.object({
  scope: z.object({ clientId: z.uuid(), productId: z.uuid(), projectId: z.uuid() }),
  errors: z.array(planProblemSchema),
  warnings: z.array(planProblemSchema),
  fit: planFitResultSchema,
});

interface Row {
  formatVersion: number;
  id: string;
  customerId: string;
  repositoryId: string;
  planPath: string;
  digest: string;
  contextDigest: string;
  grid: Prisma.JsonValue;
  edges: Prisma.JsonValue;
  result: Prisma.JsonValue;
  createdAt: Date;
}

function recordOf(row: Row): PlanCheckRecord {
  if (row.formatVersion === 1)
    return {
      formatVersion: 1,
      id: row.id,
      customerId: row.customerId,
      repositoryId: row.repositoryId,
      planPath: row.planPath,
      digest: row.digest,
      contextDigest: row.contextDigest,
      createdAt: row.createdAt.toISOString(),
      raw: { grid: row.grid, edges: row.edges, result: row.result },
    };
  if (row.formatVersion !== 2)
    throw new Error(`Unsupported plan check format ${String(row.formatVersion)}`);
  const result = resultSchema.parse(row.result);
  const fit: PlanFitResult = result.fit;
  if (fit.status !== 'checked') throw new Error(`plan check ${row.id} was kept unchecked`);
  return {
    formatVersion: 2,
    scope: result.scope,
    id: row.id,
    customerId: row.customerId,
    repositoryId: row.repositoryId,
    planPath: row.planPath,
    digest: row.digest,
    contextDigest: row.contextDigest,
    grid: planGridSchema.parse(row.grid) satisfies PlanGrid,
    edges: edgesSchema.parse(row.edges) satisfies PlanEdge[],
    errors: result.errors satisfies PlanProblem[],
    warnings: result.warnings,
    fit,
    createdAt: row.createdAt.toISOString(),
  };
}

function currentRecordOf(row: Row): CurrentPlanCheckRecord {
  const record = recordOf(row);
  if (record.formatVersion !== 2)
    throw new ProductError('PLAN_CHANGED', 'A legacy check is readable as history only');
  return record;
}

const whereKey = (key: PlanCheckKey) => ({
  customerId_repositoryId_planPath_digest_contextDigest: {
    customerId: key.customerId,
    repositoryId: key.repositoryId,
    planPath: key.planPath,
    digest: key.digest,
    contextDigest: key.contextDigest,
  },
});

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';

export class PrismaPlanCheckStore implements IPlanCheckStore {
  constructor(private readonly db: ProductDatabase) {}

  async find(key: PlanCheckKey): Promise<PlanCheckRecord | null> {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productPlanCheck.findUnique({ where: whereKey(key) });
      return row === null ? null : recordOf(row);
    });
  }

  async get(customerId: string, checkId: string): Promise<PlanCheckRecord | null> {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productPlanCheck.findFirst({ where: { id: checkId, customerId } });
      return row === null ? null : recordOf(row);
    });
  }

  async ownerOf(checkId: string): Promise<PlanCheckOwner | null> {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productPlanCheck.findUnique({ where: { id: checkId } });
      if (row === null) return null;
      const record = recordOf(row);
      return {
        customerId: record.customerId,
        projectId: record.formatVersion === 2 ? record.scope.projectId : null,
      };
    });
  }

  async keep(check: PlanCheckKeep): Promise<CurrentPlanCheckRecord> {
    try {
      return await this.db.$transaction(async (tx) => {
        const kept = await tx.productPlanCheck.findUnique({ where: whereKey(check) });
        if (kept !== null) return currentRecordOf(kept);
        const row = await tx.productPlanCheck.create({
          data: {
            formatVersion: 2,
            customerId: check.customerId,
            repositoryId: check.repositoryId,
            planPath: check.planPath,
            digest: check.digest,
            contextDigest: check.contextDigest,
            grid: check.grid,
            edges: check.edges as unknown as Prisma.InputJsonValue,
            result: {
              scope: check.scope,
              errors: check.errors,
              warnings: check.warnings,
              fit: check.fit,
            },
          },
        });
        return currentRecordOf(row);
      });
    } catch (error) {
      // Another keep of the same key won the insert: read what it kept.
      if (!isUniqueViolation(error)) throw error;
      const kept = await this.find(check);
      if (kept === null) throw error;
      if (kept.formatVersion !== 2)
        throw new ProductError('PLAN_CHANGED', 'A legacy check is readable as history only');
      return kept;
    }
  }
}
