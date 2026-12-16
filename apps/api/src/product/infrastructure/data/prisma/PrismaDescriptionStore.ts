import type { ProductDescription, ProductDescriptionRevision } from '@prisma/client';
import { type ProductSubjectRef, subjectKindSchema } from '@rogo/api-schemas';
import { nextAttachmentOpAt } from '../../../core/attachment-ops/order.js';
import { descriptionAttachmentOperations } from '../../../core/descriptions/attachment-operations.js';
import {
  descriptionDigest,
  nextRevision,
  restoredBody,
} from '../../../core/descriptions/revisions.js';
import type { Description, DescriptionRevision } from '../../../core/domain/types.js';
import type {
  DescriptionRestore,
  DescriptionWrite,
  IDescriptionStore,
} from '../../../core/ports/DescriptionStore.port.js';
import { ProductError } from '../../../core/subjects/errors.js';
import { type ProductDatabase, type ProductTransaction, productWrite } from './product-write.js';

function descriptionOf(row: ProductDescription): Description {
  return {
    customerId: row.customerId,
    subject: { kind: subjectKindSchema.parse(row.subjectKind), id: row.subjectId },
    body: row.body,
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
  };
}
function revisionOf(row: ProductDescriptionRevision): DescriptionRevision {
  return {
    ...descriptionOf(row),
    id: row.id,
    digest: row.digest,
    by: row.by,
    source: row.source === 'ask' ? 'ask' : 'person',
    sourceNoteIds: [...row.sourceNoteIds],
    opId: row.opId,
  };
}
export class PrismaDescriptionStore implements IDescriptionStore {
  constructor(private readonly db: ProductDatabase) {}
  revisionOwner(id: string) {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productDescriptionRevision.findUnique({
        where: { id },
        select: { customerId: true, subjectKind: true, subjectId: true },
      });
      return row
        ? {
            customerId: row.customerId,
            subject: { kind: subjectKindSchema.parse(row.subjectKind), id: row.subjectId },
          }
        : null;
    });
  }
  get(customerId: string, subject: ProductSubjectRef): Promise<Description | null> {
    return this.db.$transaction(async (tx) => {
      const found = await tx.productDescription.findFirst({
        where: { customerId, subjectKind: subject.kind, subjectId: subject.id },
      });
      return found === null ? null : descriptionOf(found);
    });
  }
  revisions(customerId: string, subject: ProductSubjectRef): Promise<DescriptionRevision[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productDescriptionRevision.findMany({
        where: { customerId, subjectKind: subject.kind, subjectId: subject.id },
        orderBy: { revision: 'asc' },
      });
      return rows.map((row) => revisionOf(row));
    });
  }
  write(input: DescriptionWrite): Promise<Description> {
    return productWrite(this.db, 'description.write', input, (tx) => this.save(tx, input));
  }
  restore(input: DescriptionRestore): Promise<Description> {
    return productWrite(this.db, 'description.restore', input, async (tx) => {
      const revisions = await tx.productDescriptionRevision.findMany({
        where: {
          customerId: input.customerId,
          subjectKind: input.subject.kind,
          subjectId: input.subject.id,
        },
        orderBy: { revision: 'asc' },
      });
      const body = restoredBody(
        revisions.map((row) => revisionOf(row)),
        input.revision,
      );
      return this.save(tx, { ...input, body, source: 'person', sourceNoteIds: [] }, true);
    });
  }
  private async save(
    tx: ProductTransaction,
    input: DescriptionWrite,
    restore = false,
  ): Promise<Description> {
    const key = { subjectKind: input.subject.kind, subjectId: input.subject.id };
    const row = await tx.productDescription.findUnique({ where: { subjectKind_subjectId: key } });
    if (row !== null && row.customerId !== input.customerId)
      throw new ProductError('NOT_FOUND', 'Subject not found');
    const current = row === null ? null : descriptionOf(row);
    if ((current?.revision ?? 0) !== input.baseRevision)
      throw new ProductError('STALE', 'Description changed', { current });
    const revision = nextRevision(current, input.body, restore);
    if (current !== null && revision === current.revision) return current;
    const updatedAt = new Date();
    const answer = await tx.productDescription.upsert({
      where: { subjectKind_subjectId: key },
      create: { ...key, customerId: input.customerId, revision, body: input.body, updatedAt },
      update: { revision, body: input.body, updatedAt },
    });
    const savedRevision = await tx.productDescriptionRevision.create({
      data: {
        ...key,
        customerId: input.customerId,
        revision,
        body: input.body,
        digest: descriptionDigest(input.body),
        by: input.by,
        source: input.source,
        sourceNoteIds: input.sourceNoteIds,
        opId: input.opId,
        updatedAt,
      },
    });
    const latest = await tx.productAttachmentOp.findFirst({
      where: { customerId: input.customerId },
      orderBy: { createdAt: 'desc' },
    });
    for (const operation of descriptionAttachmentOperations(
      input,
      savedRevision.id,
      nextAttachmentOpAt(latest?.createdAt.toISOString() ?? null, updatedAt.toISOString()),
    )) {
      await tx.productAttachmentOp.create({
        data: { ...operation, createdAt: new Date(operation.createdAt) },
      });
    }
    return descriptionOf(answer);
  }
}
