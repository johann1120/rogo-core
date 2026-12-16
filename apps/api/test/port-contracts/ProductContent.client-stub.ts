// A Prisma query surface for the content adapter contracts. This is intentionally
// independent of the product port fakes: real adapter queries map these DB rows.
import { randomUUID } from 'node:crypto';
import type {
  ProductAttachmentOp,
  ProductDescription,
  ProductDescriptionRevision,
  ProductNote,
  ProductReceipt,
} from '@prisma/client';
import type {
  ProductDatabase,
  ProductTransaction,
} from '../../src/product/infrastructure/data/prisma/product-write.js';

interface Subject {
  subjectKind: string;
  subjectId: string;
}
type ScopedSubject = Subject & { customerId: string };
const sameSubject = (row: Subject, key: Subject) =>
  row.subjectKind === key.subjectKind && row.subjectId === key.subjectId;
export function productContentClientStub(): ProductDatabase & {
  failRevision(): void;
  attachmentOps(): ProductAttachmentOp[];
} {
  let descriptions: ProductDescription[] = [];
  let revisions: ProductDescriptionRevision[] = [];
  let notes: ProductNote[] = [];
  let receipts: ProductReceipt[] = [];
  let attachmentOps: ProductAttachmentOp[] = [];
  let failNextRevision = false;
  let tail: Promise<unknown> = Promise.resolve();
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    productReceipt: {
      findUnique: ({
        where,
      }: {
        where: { customerId_opId: { customerId: string; opId: string } };
      }) =>
        Promise.resolve(
          structuredClone(
            receipts.find(
              (r) =>
                r.customerId === where.customerId_opId.customerId &&
                r.opId === where.customerId_opId.opId,
            ) ?? null,
          ),
        ),
      create: ({ data }: { data: Omit<ProductReceipt, 'createdAt'> }) => {
        const row = { ...structuredClone(data), createdAt: new Date() };
        receipts.push(row);
        return Promise.resolve(structuredClone(row));
      },
    },
    productAttachmentOp: {
      findFirst: ({ where }: { where: { customerId: string } }) =>
        Promise.resolve(
          structuredClone(
            attachmentOps
              .filter((row) => row.customerId === where.customerId)
              .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null,
          ),
        ),
      create: ({ data }: { data: ProductAttachmentOp }) => {
        attachmentOps.push(structuredClone(data));
        return Promise.resolve(structuredClone(data));
      },
    },
    productDescription: {
      findFirst: ({ where }: { where: ScopedSubject }) =>
        Promise.resolve(
          structuredClone(
            descriptions.find((r) => r.customerId === where.customerId && sameSubject(r, where)) ??
              null,
          ),
        ),
      findUnique: ({ where }: { where: { subjectKind_subjectId: Subject } }) =>
        Promise.resolve(
          structuredClone(
            descriptions.find((r) => sameSubject(r, where.subjectKind_subjectId)) ?? null,
          ),
        ),
      upsert: ({
        where,
        create,
        update,
      }: {
        where: { subjectKind_subjectId: Subject };
        create: ProductDescription;
        update: Pick<ProductDescription, 'revision' | 'body' | 'updatedAt'>;
      }) => {
        let row = descriptions.find((r) => sameSubject(r, where.subjectKind_subjectId));
        if (row === undefined) {
          row = structuredClone(create);
          descriptions.push(row);
        } else Object.assign(row, structuredClone(update));
        return Promise.resolve(structuredClone(row));
      },
    },
    productDescriptionRevision: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(revisions.find((row) => row.id === where.id) ?? null),
      findMany: ({ where }: { where: ScopedSubject; orderBy: { revision: 'asc' } }) =>
        Promise.resolve(
          structuredClone(
            revisions
              .filter((r) => r.customerId === where.customerId && sameSubject(r, where))
              .toSorted((a, b) => a.revision - b.revision),
          ),
        ),
      create: ({ data }: { data: Omit<ProductDescriptionRevision, 'id'> }) => {
        if (failNextRevision) {
          failNextRevision = false;
          throw new Error('revision insert failed');
        }
        const row = { ...structuredClone(data), id: randomUUID() };
        revisions.push(row);
        return Promise.resolve(structuredClone(row));
      },
    },
    productNote: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(notes.find((row) => row.id === where.id) ?? null),
      findFirst: ({ where }: { where: { id: string; customerId: string } }) =>
        Promise.resolve(
          structuredClone(
            notes.find((r) => r.id === where.id && r.customerId === where.customerId) ?? null,
          ),
        ),
      findMany: ({
        where,
      }: {
        where: ScopedSubject;
        orderBy: { createdAt?: 'desc'; id?: 'desc' }[];
      }) =>
        Promise.resolve(
          structuredClone(
            notes
              .filter((r) => r.customerId === where.customerId && sameSubject(r, where))
              .toSorted(
                (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
              ),
          ),
        ),
      create: ({
        data,
      }: {
        data: Pick<ProductNote, 'customerId' | 'subjectKind' | 'subjectId' | 'body' | 'by'>;
      }) => {
        const row: ProductNote = {
          ...structuredClone(data),
          id: randomUUID(),
          version: 1,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        notes.push(row);
        return Promise.resolve(structuredClone(row));
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<
          Pick<ProductNote, 'body' | 'by' | 'subjectKind' | 'subjectId' | 'updatedAt'>
        > & { version: { increment: number } };
      }) => {
        const row = notes.find((r) => r.id === where.id);
        if (row === undefined) throw new Error('Prisma note update missed');
        const { version, ...fields } = data;
        Object.assign(row, structuredClone(fields));
        row.version += version.increment;
        return Promise.resolve(structuredClone(row));
      },
      delete: ({ where }: { where: { id: string } }) => {
        const row = notes.find((r) => r.id === where.id);
        if (row === undefined) throw new Error('Prisma note delete missed');
        notes = notes.filter((r) => r.id !== where.id);
        return Promise.resolve(structuredClone(row));
      },
    },
  };
  return {
    attachmentOps: () => structuredClone(attachmentOps),
    failRevision: () => {
      failNextRevision = true;
    },
    $transaction: <T>(change: (transaction: ProductTransaction) => Promise<T>): Promise<T> => {
      const result = tail.then(async () => {
        const before = structuredClone({ descriptions, revisions, notes, receipts, attachmentOps });
        try {
          return await change(tx as unknown as ProductTransaction);
        } catch (error) {
          ({ descriptions, revisions, notes, receipts, attachmentOps } = before);
          throw error;
        }
      });
      tail = result.catch(() => null);
      return result;
    },
  } as unknown as ProductDatabase & {
    failRevision(): void;
    attachmentOps(): ProductAttachmentOp[];
  };
}
