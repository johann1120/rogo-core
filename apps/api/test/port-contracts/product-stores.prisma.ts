import { randomUUID } from 'node:crypto';
import type { AttachmentOperation } from '../../src/product/core/domain/types.js';
import { PrismaAreaStore } from '../../src/product/infrastructure/data/prisma/PrismaAreaStore.js';
import { PrismaFeatureLinkStore } from '../../src/product/infrastructure/data/prisma/PrismaFeatureLinkStore.js';
import { PrismaFeatureStore } from '../../src/product/infrastructure/data/prisma/PrismaFeatureStore.js';
import { PrismaIdeaStore } from '../../src/product/infrastructure/data/prisma/PrismaIdeaStore.js';
import type { ProductDatabase } from '../../src/product/infrastructure/data/prisma/product-write.js';
import type { ProductStoresHarness } from './product-stores.harness.js';

export function prismaProductStores(
  db: ProductDatabase,
  customerId: string,
  otherCustomerId: string,
  failNextCommit: () => void,
  teardown?: () => Promise<void>,
): ProductStoresHarness {
  return {
    customerId,
    otherCustomerId,
    areas: new PrismaAreaStore(db),
    features: new PrismaFeatureStore(db),
    ideas: new PrismaIdeaStore(db),
    links: new PrismaFeatureLinkStore(db),
    failNextCommit,
    ...(teardown === undefined ? {} : { teardown }),
    seedContent: (subject) =>
      db.$transaction(async (tx) => {
        const where = { customerId, subjectKind: subject.kind, subjectId: subject.id };
        await tx.productDescription.create({
          data: { ...where, body: 'Current description', revision: 1 },
        });
        await tx.productDescriptionRevision.create({
          data: {
            ...where,
            body: 'Current description',
            revision: 1,
            digest: 'a'.repeat(64),
            by: 'person:a',
            source: 'person',
            sourceNoteIds: [],
            opId: randomUUID(),
          },
        });
        await tx.productNote.create({ data: { ...where, body: 'A note', by: 'person:a' } });
      }),
    content: (subject) =>
      db.$transaction(async (tx) => {
        const where = { customerId, subjectKind: subject.kind, subjectId: subject.id };
        const description = await tx.productDescription.findFirst({ where });
        return {
          description: description?.body ?? null,
          revisions: (await tx.productDescriptionRevision.findMany({ where })).map(
            (row) => row.body,
          ),
          notes: (await tx.productNote.findMany({ where })).map((row) => row.body),
        };
      }),
    ops: () =>
      db.$transaction(async (tx) =>
        (
          await tx.productAttachmentOp.findMany({
            where: { customerId },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          })
        ).map((row): AttachmentOperation => {
          if (row.op !== 'link' && row.op !== 'unlink' && row.op !== 'relink')
            throw new Error('Invalid stored operation');
          return {
            ...row,
            op: row.op,
            doneAt: row.doneAt?.toISOString() ?? null,
            createdAt: row.createdAt.toISOString(),
          };
        }),
      ),
  };
}
