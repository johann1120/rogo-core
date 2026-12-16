// The `activityRecord` delegate the production ActivityExecutor calls, over the harness store's
// map — the stub test/integration/activity-executor.int.spec.ts runs the real executor on, kept
// beside the activity-data-model characterization specs (_plans/activity-data-model.md 0.2).

import { Prisma, type PrismaClient } from '@prisma/client';

import type {
  ActivityRecordRow,
  InMemoryStore,
} from '../../../../src/shared/core/ports/__fakes__/store.js';

type Where = Record<string, unknown>;

// `Prisma.DbNull` is how a JSON column is cleared; the row keeps a plain null.
function written(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [key, value === Prisma.DbNull ? null : value]),
  );
}

function matches(row: ActivityRecordRow, where: Where): boolean {
  return Object.entries(where).every(([key, wanted]) => {
    const value: unknown = new Map(Object.entries(row)).get(key);
    if (typeof wanted === 'object' && wanted !== null && 'in' in wanted) {
      return (wanted as { in: unknown[] }).in.includes(value);
    }
    if (typeof wanted === 'object' && wanted !== null && 'not' in wanted) {
      return (value ?? null) !== wanted.not;
    }
    return value === wanted;
  });
}

export function storePrisma(store: InMemoryStore): PrismaClient {
  const create = (data: Record<string, unknown>): ActivityRecordRow => {
    const now = new Date();
    const row = {
      maxAttempts: 3,
      outputData: null,
      errorMessage: null,
      deliveredSha: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
      ...written(data),
    } as unknown as ActivityRecordRow;
    store.activityRecords.set(row.id, row);
    return row;
  };
  const update = (id: string, data: Record<string, unknown>): ActivityRecordRow => {
    const row = store.activityRecords.get(id);
    if (row === undefined) throw new Error(`activity record ${id} not found`);
    const next = { ...row, ...written(data), updatedAt: new Date() };
    store.activityRecords.set(id, next);
    return next;
  };
  return {
    activityRecord: {
      create: ({ data }: { data: Record<string, unknown> }) => Promise.resolve(create(data)),
      upsert: (args: {
        where: { id: string };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) =>
        Promise.resolve(
          store.activityRecords.has(args.where.id)
            ? update(args.where.id, args.update)
            : create(args.create),
        ),
      update: ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) =>
        Promise.resolve(update(where.id, data)),
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(store.activityRecords.get(where.id) ?? null),
      findMany: ({ where }: { where: Where }) =>
        Promise.resolve(
          [...store.activityRecords.values()]
            .filter((row) => matches(row, where))
            .toSorted((a, b) => (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0)),
        ),
    },
  } as unknown as PrismaClient;
}
