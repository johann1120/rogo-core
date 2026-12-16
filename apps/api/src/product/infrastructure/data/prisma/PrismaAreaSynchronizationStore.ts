import type { Prisma } from '@prisma/client';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import type { Area } from '../../../core/domain/types.js';
import type { ProductScope } from '../../../core/ports/AreaMappings.port.js';
import type {
  AreaSyncCommand,
  AreaSyncOperation,
  IAreaSynchronizationStore,
} from '../../../core/ports/AreaSynchronizationStore.port.js';
import { ProductError } from '../../../core/subjects/errors.js';
import type { ProductDatabase } from './product-write.js';

function operationOf(row: {
  customerId: string;
  opId: string;
  productId: string;
  command: unknown;
  digest: string;
  status: string;
  areaId: string | null;
  answer: unknown;
  basis: unknown;
  error: string | null;
  updatedAt: Date;
}): AreaSyncOperation {
  if (!['pending', 'failed', 'complete', 'conflict'].includes(row.status))
    throw new Error('Unknown stored area synchronization status');
  return {
    ...row,
    command: row.command as AreaSyncCommand,
    status: row.status as AreaSyncOperation['status'],
    answer: row.answer as AreaSyncOperation['answer'],
    basis: row.basis as AreaSyncOperation['basis'],
    updatedAt: row.updatedAt.toISOString(),
  };
}
export class PrismaAreaSynchronizationStore implements IAreaSynchronizationStore {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(readonly db: ProductDatabase) {}
  exclusive<T>(customerId: string, action: () => Promise<T>): Promise<T> {
    // Separate from productWrite's lock: content/link owners keep their own short transactions.
    const lockKey = `product-sync:${customerId}`;
    const result = this.tail.then(() =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
          return action();
        },
        { maxWait: 30_000, timeout: 300_000 },
      ),
    );
    // silent-catch-ok: the settled queue tail must continue; the caller observes result.
    this.tail = result.catch(() => null);
    return result;
  }
  reserve(productId: string, command: AreaSyncCommand, basis?: Area) {
    const { customerId, opId } = command.input;
    const digest = sha256(canonicalJson({ productId, command }));
    return this.db.$transaction(async (tx) => {
      const row = await tx.productAreaSyncOperation.upsert({
        where: { customerId_opId: { customerId, opId } },
        create: {
          customerId,
          opId,
          productId,
          command: JSON.parse(canonicalJson(command)) as Prisma.InputJsonValue,
          digest,
          ...(basis === undefined
            ? {}
            : { basis: JSON.parse(canonicalJson(basis)) as Prisma.InputJsonValue }),
        },
        update: {},
      });
      if (row.digest !== digest)
        throw new ProductError('OP_MISMATCH', 'Operation id was used with another area command');
      return operationOf(row);
    });
  }
  get(customerId: string, opId: string) {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productAreaSyncOperation.findUnique({
        where: { customerId_opId: { customerId, opId } },
      });
      return row === null ? null : operationOf(row);
    });
  }
  async save(operation: AreaSyncOperation) {
    await this.db.$transaction(async (tx) => {
      const row = await tx.productAreaSyncOperation.findUnique({
        where: {
          customerId_opId: { customerId: operation.customerId, opId: operation.opId },
        },
      });
      if (row?.digest !== operation.digest)
        throw new ProductError('OP_MISMATCH', 'Area operation changed');
      await tx.productAreaSyncOperation.update({
        where: {
          customerId_opId: { customerId: operation.customerId, opId: operation.opId },
        },
        data: {
          status: operation.status,
          areaId: operation.areaId,
          error: operation.error,
          ...(operation.answer === null
            ? {}
            : { answer: JSON.parse(canonicalJson(operation.answer)) as Prisma.InputJsonValue }),
        },
      });
    });
  }
  list(scope?: ProductScope) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productAreaSyncOperation.findMany({
        where:
          scope === undefined
            ? {}
            : {
                customerId: scope.customerId,
                productId: scope.productId,
              },
        orderBy: [{ updatedAt: 'asc' }, { opId: 'asc' }],
      });
      return rows.map((row) => operationOf(row));
    });
  }
}
