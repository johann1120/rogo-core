import type { ProductSubjectRef } from '@rogo/api-schemas';
import { nextAttachmentOpAt } from '../../../core/attachment-ops/order.js';
import type { ProductWrite } from '../../../core/domain/types.js';
import type { ProductTransaction } from './product-write.js';

export async function queueFiles(
  tx: ProductTransaction,
  input: ProductWrite,
  from: { kind: string; id: string },
  to?: { kind: string; id: string },
): Promise<void> {
  const latest = await tx.productAttachmentOp.findFirst({
    where: { customerId: input.customerId },
    orderBy: { createdAt: 'desc' },
  });
  await tx.productAttachmentOp.create({
    data: {
      createdAt: new Date(
        nextAttachmentOpAt(latest?.createdAt.toISOString() ?? null, new Date().toISOString()),
      ),
      customerId: input.customerId,
      op: to === undefined ? 'unlink' : 'relink',
      fileIds: [],
      fromKind: from.kind,
      fromId: from.id,
      toKind: to?.kind ?? null,
      toId: to?.id ?? null,
      opId: input.opId,
    },
  });
}
export async function removeContent(
  tx: ProductTransaction,
  input: ProductWrite,
  subject: ProductSubjectRef,
): Promise<void> {
  const where = { customerId: input.customerId, subjectKind: subject.kind, subjectId: subject.id };
  const revisions = await tx.productDescriptionRevision.findMany({ where, select: { id: true } });
  for (const revision of revisions)
    await queueFiles(tx, input, { kind: 'description_revision', id: revision.id });
  await tx.productDescription.deleteMany({ where });
  await tx.productDescriptionRevision.deleteMany({ where });
  await tx.productNote.deleteMany({ where });
  await queueFiles(tx, input, subject);
}
export async function moveContent(
  tx: ProductTransaction,
  customerId: string,
  from: ProductSubjectRef,
  to: ProductSubjectRef,
): Promise<void> {
  const where = { customerId, subjectKind: from.kind, subjectId: from.id };
  const data = { subjectKind: to.kind, subjectId: to.id };
  await tx.productDescription.updateMany({ where, data });
  await tx.productDescriptionRevision.updateMany({ where, data });
  await tx.productNote.updateMany({ where, data });
}
