import type { ProductAttachmentOp } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { nextAttachmentOpAt } from '../../../core/attachment-ops/order.js';
import type { AttachmentOperation } from '../../../core/domain/types.js';
import type {
  AttachmentEnqueue,
  AttachmentOpCursor,
  AttachmentOpResult,
  IAttachmentOps,
} from '../../../core/ports/AttachmentOps.port.js';
import { type ProductDatabase, productWrite } from './product-write.js';

function operationOf(row: ProductAttachmentOp): AttachmentOperation {
  if (!['link', 'unlink', 'relink'].includes(row.op))
    throw new Error(`Unknown product attachment operation ${row.op}`);
  return {
    ...row,
    op: row.op as AttachmentOperation['op'],
    createdAt: row.createdAt.toISOString(),
    doneAt: row.doneAt?.toISOString() ?? null,
  };
}
export class PrismaAttachmentOps implements IAttachmentOps {
  constructor(private readonly db: ProductDatabase) {}
  enqueue(input: AttachmentEnqueue): Promise<AttachmentOperation> {
    return productWrite(this.db, 'subject.attachment', input, async (tx) => {
      const latest = await tx.productAttachmentOp.findFirst({
        where: { customerId: input.customerId },
        orderBy: { createdAt: 'desc' },
      });
      return operationOf(
        await tx.productAttachmentOp.create({
          data: {
            createdAt: new Date(
              nextAttachmentOpAt(latest?.createdAt.toISOString() ?? null, new Date().toISOString()),
            ),
            customerId: input.customerId,
            op: input.op,
            fileIds: input.fileIds,
            fromKind: input.from?.kind ?? null,
            fromId: input.from?.id ?? null,
            toKind: input.to?.kind ?? null,
            toId: input.to?.id ?? null,
            opId: input.opId,
          },
        }),
      );
    });
  }
  async get(customerId: string, id: string): Promise<AttachmentOperation | null> {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productAttachmentOp.findFirst({ where: { id, customerId } });
      return row === null ? null : operationOf(row);
    });
  }
  async pending(limit: number, customerId?: string, after?: AttachmentOpCursor) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productAttachmentOp.findMany({
        where: {
          doneAt: null,
          ...(customerId === undefined ? {} : { customerId }),
          ...(after === undefined ? {} : { id: { not: after.id } }),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        // Exclude the anchor explicitly instead of skip:1: done anchors do not match where,
        // while the database still compares their original microsecond-precise order tuple.
        ...(after === undefined ? {} : { cursor: { id: after.id } }),
        take: limit,
      });
      return rows.map((row) => operationOf(row));
    });
  }
  async process(
    id: string,
    maxAttempts: number,
    apply: (operation: AttachmentOperation) => Promise<void>,
  ): Promise<AttachmentOpResult | null> {
    return this.db.$transaction(
      async (tx) => {
        const candidate = await tx.productAttachmentOp.findUnique({ where: { id } });
        if (candidate === null) return null;
        const lockKey = `product:${candidate.customerId}`;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
        const row = await tx.productAttachmentOp.findUnique({ where: { id } });
        if (row?.doneAt !== null) return null;
        const first = await tx.productAttachmentOp.findFirst({
          where: { customerId: row.customerId, doneAt: null },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        if (first?.id !== id) return null;
        const alive: Record<string, () => Promise<unknown>> = {
          area: () =>
            tx.productArea.findFirst({ where: { id: row.toId ?? '', customerId: row.customerId } }),
          feature: () =>
            tx.productFeature.findFirst({
              where: { id: row.toId ?? '', customerId: row.customerId },
            }),
          idea: () =>
            tx.productIdea.findFirst({ where: { id: row.toId ?? '', customerId: row.customerId } }),
          description_revision: () =>
            tx.productDescriptionRevision.findFirst({
              where: { id: row.toId ?? '', customerId: row.customerId },
            }),
        };
        if (
          row.toKind !== null &&
          alive[row.toKind] !== undefined &&
          (await alive[row.toKind]?.()) === null
        ) {
          const skipped = await tx.productAttachmentOp.update({
            where: { id },
            data: { doneAt: new Date() },
          });
          return { status: 'skipped', operation: operationOf(skipped) };
        }
        try {
          await apply(operationOf(row));
          return {
            status: 'done',
            operation: operationOf(
              await tx.productAttachmentOp.update({ where: { id }, data: { doneAt: new Date() } }),
            ),
          };
        } catch (error) {
          const attempts = row.attempts + 1;
          const updated = await tx.productAttachmentOp.update({
            where: { id },
            data: {
              attempts,
              lastError: errorMessage(error),
              ...(attempts >= maxAttempts ? { doneAt: new Date() } : {}),
            },
          });
          return {
            status: attempts >= maxAttempts ? 'gave_up' : 'failed',
            operation: operationOf(updated),
            error,
          };
        }
      },
      { timeout: 30_000 },
    );
  }
}
