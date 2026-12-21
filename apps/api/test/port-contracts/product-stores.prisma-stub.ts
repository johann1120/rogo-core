// A Prisma client stub, not a domain fake: executes the adapter's query shapes and records them.
import { randomUUID } from 'node:crypto';
import type { ProductDatabase } from '../../src/product/infrastructure/data/prisma/product-write.js';

type Row = Record<string, unknown>;
interface Args {
  where?: Row;
  cursor?: Row;
  data?: Row;
  create?: Row;
  update?: Row;
  select?: Record<string, boolean>;
  take?: number;
  orderBy?: Record<string, 'asc' | 'desc'> | Record<string, 'asc' | 'desc'>[];
}
export interface ProductQuery {
  transaction: number;
  model: string;
  method: string;
  args: Args;
}
const MODELS = [
  'productArea',
  'productAreaActivation',
  'productWorkItem',
  'productWorkArea',
  'productRepository',
  'productAreaMapping',
  'productAreaSyncOperation',
  'productFeature',
  'productIdea',
  'productFeatureWorkItem',
  'productDescription',
  'productDescriptionRevision',
  'productNote',
  'productReceipt',
  'productAttachmentOp',
  'productPlanCheck',
  'productPlanFiling',
  'productTicketBoardConnection',
  'productTicketTriage',
  'productTicketWorkLink',
  'productTicketPreview',
  'productTicketTriageFailure',
  'productWorkPolicy',
  'productRequestHold',
] as const;
function fieldValue(row: Row, key: string): unknown {
  return Object.entries(row).find(([name]) => name === key)?.[1];
}
function selectRow(row: Row, select: Args['select']): Row {
  return select === undefined
    ? structuredClone(row)
    : Object.fromEntries(
        Object.entries(select)
          .filter(([, included]) => included)
          .map(([key]) => [key, structuredClone(fieldValue(row, key))]),
      );
}
function compareRows(a: Row, b: Row, orderBy: Args['orderBy']): number {
  const fields = (orderBy === undefined ? [] : [orderBy]).flat();
  for (const field of fields)
    for (const [key, order] of Object.entries(field)) {
      const av = fieldValue(a, key);
      const bv = fieldValue(b, key);
      const cmp =
        av instanceof Date && bv instanceof Date
          ? av.getTime() - bv.getTime()
          : String(av).localeCompare(String(bv));
      if (cmp !== 0) return order === 'asc' ? cmp : -cmp;
    }
  return 0;
}
function atCursor(row: Row, rows: readonly Row[], args: Args): boolean {
  if (args.cursor === undefined) return true;
  const anchor = rows.find((candidate) => matches(candidate, args.cursor));
  return anchor !== undefined && compareRows(row, anchor, args.orderBy) >= 0;
}
function matchesCondition(row: Row, key: string, test: Row): boolean {
  if (test['lte'] instanceof Date) return (fieldValue(row, key) as Date) <= test['lte'];
  if (test['gte'] instanceof Date) return (fieldValue(row, key) as Date) >= test['gte'];
  if ('not' in test) return fieldValue(row, key) !== test['not'];
  if ('in' in test) return (test['in'] as unknown[]).includes(fieldValue(row, key));
  if ('has' in test) return (fieldValue(row, key) as unknown[]).includes(test['has']);
  throw new Error(`Unsupported Prisma stub condition: ${key}`);
}
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND')
      return (Array.isArray(value) ? value : [value]).every((part) => matches(row, part as Row));
    if (key === 'OR') return (value as Row[]).some((part) => matches(row, part));
    if (
      key === 'customerId_productId_repositoryId' ||
      key === 'customerId_productId_repositoryId_functionalAreaId' ||
      key === 'workItemId_areaId' ||
      key === 'areaId_repositoryId' ||
      key === 'customerId_projectId_title' ||
      key === 'customerId_opId' ||
      key === 'subjectKind_subjectId' ||
      key === 'subjectKind_subjectId_revision' ||
      key === 'customerId_repositoryId_planPath_digest_contextDigest' ||
      key === 'customerId_repositoryId_planPath_digest' ||
      key === 'customerId_provider_ticketsBoardId' ||
      key === 'connectionId_key' ||
      key === 'connectionId_ticketId' ||
      key === 'customerId_productId' ||
      key === 'customerId_requestId'
    )
      return matches(row, value as Row);
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value instanceof Date)
    ) {
      const test = value as Row;
      return matchesCondition(row, key, test);
    }
    return fieldValue(row, key) === value;
  });
}
function update(row: Row, data: Row): void {
  for (const [key, value] of Object.entries(data)) {
    Object.defineProperty(row, key, {
      value:
        value !== null && typeof value === 'object' && 'increment' in value
          ? Number(fieldValue(row, key)) + Number(value.increment)
          : value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  if (Object.keys(data).length > 0 && 'updatedAt' in row) row['updatedAt'] = new Date();
}
function defaults(model: string): Row {
  const common = { createdAt: new Date(), updatedAt: new Date() };
  const entries: Record<string, Row> = {
    productArea: {
      ...common,
      id: randomUUID(),
      version: 1,
      isGeneral: false,
      productId: null,
      projectId: null,
      parentId: null,
      archivedAt: null,
      convertedFromIdeaId: null,
    },
    productAreaSyncOperation: {
      basis: null,
      status: 'pending',
      areaId: null,
      answer: null,
      error: null,
      updatedAt: new Date(),
    },
    productWorkItem: { version: 1, linkedAt: new Date() },
    productWorkArea: { linkedAt: new Date() },
    productFeature: {
      ...common,
      id: randomUUID(),
      version: 1,
      archivedAt: null,
      convertedFromIdeaId: null,
    },
    productIdea: {
      ...common,
      id: randomUUID(),
      version: 1,
      convertedToFeatureId: null,
      convertedToAreaId: null,
    },
    productFeatureWorkItem: { version: 1, linkedAt: new Date() },
    productDescription: { updatedAt: new Date() },
    productDescriptionRevision: { id: randomUUID(), updatedAt: new Date() },
    productNote: { ...common, id: randomUUID(), version: 1 },
    productReceipt: { createdAt: new Date() },
    productPlanCheck: { id: randomUUID(), createdAt: new Date() },
    productPlanFiling: {
      id: randomUUID(),
      status: 'filing',
      filed: null,
      createdAt: new Date(),
      filedAt: null,
    },
    productTicketBoardConnection: { ...common, id: randomUUID(), tokenSealed: null },
    productTicketTriage: { ...common, openRound: false },
    productTicketWorkLink: {},
    productAttachmentOp: {
      id: randomUUID(),
      doneAt: null,
      attempts: 0,
      lastError: null,
      createdAt: new Date(),
    },
  };
  return new Map(Object.entries(entries)).get(model) ?? {};
}
export function productPrismaStub(): {
  db: ProductDatabase;
  queries: ProductQuery[];
  failNextCommit(): void;
} {
  let tables = new Map<string, Row[]>(MODELS.map((model) => [model, []]));
  let tail: Promise<unknown> = Promise.resolve();
  let failure = false;
  let transaction = 0;
  const queries: ProductQuery[] = [];
  const delegate = (model: string) => {
    const run = (method: string, args: Args = {}): Promise<unknown> => {
      queries.push({ transaction, model, method, args: structuredClone(args) });
      const rows = tables.get(model);
      if (rows === undefined) throw new Error(`Unknown Prisma stub model ${model}`);
      const found = rows
        .filter((row) => matches(row, args.where) && atCursor(row, rows, args))
        .toSorted((a, b) => compareRows(a, b, args.orderBy));
      switch (method) {
        case 'findUnique':
        case 'findFirst': {
          return Promise.resolve(found[0] === undefined ? null : selectRow(found[0], args.select));
        }
        case 'findMany': {
          return Promise.resolve(
            found
              .toSorted((a, b) => compareRows(a, b, args.orderBy))
              .slice(0, args.take ?? found.length)
              .map((row) => selectRow(row, args.select)),
          );
        }
        case 'count': {
          return Promise.resolve(found.length);
        }
        case 'create': {
          const row = { ...defaults(model), ...args.data };
          rows.push(row);
          return Promise.resolve(selectRow(row, args.select));
        }
        case 'update': {
          const row = found[0];
          if (row === undefined) throw new Error('Prisma P2025');
          update(row, args.data ?? {});
          return Promise.resolve(selectRow(row, args.select));
        }
        case 'updateMany': {
          for (const row of found) update(row, args.data ?? {});
          return Promise.resolve({ count: found.length });
        }
        case 'delete': {
          const row = found[0];
          if (row === undefined) throw new Error('Prisma P2025');
          tables.set(
            model,
            rows.filter((candidate) => candidate !== row),
          );
          return Promise.resolve(selectRow(row, args.select));
        }
        case 'deleteMany': {
          tables.set(
            model,
            rows.filter((row) => !matches(row, args.where)),
          );
          return Promise.resolve({ count: found.length });
        }
        case 'upsert': {
          const row = found[0];
          if (row !== undefined) {
            update(row, args.update ?? {});
            return Promise.resolve(selectRow(row, args.select));
          }
          const created = { ...defaults(model), ...args.create };
          rows.push(created);
          return Promise.resolve(selectRow(created, args.select));
        }
        default: {
          throw new Error(`Unsupported Prisma stub query ${method}`);
        }
      }
    };
    return Object.fromEntries(
      [
        'findUnique',
        'findFirst',
        'findMany',
        'count',
        'create',
        'update',
        'updateMany',
        'delete',
        'deleteMany',
        'upsert',
      ].map((method) => [method, (args: Args) => run(method, args)]),
    );
  };
  const tx = {
    ...Object.fromEntries(MODELS.map((model) => [model, delegate(model)])),
    $queryRaw: () => Promise.resolve([]),
  };
  const db = {
    $transaction: <T>(callback: (client: typeof tx) => Promise<T>): Promise<T> => {
      const result = tail.then(async () => {
        transaction += 1;
        const before = structuredClone(tables);
        try {
          const answer = await callback(tx);
          if (failure) {
            failure = false;
            throw new Error('injected rollback');
          }
          return answer;
        } catch (error) {
          tables = before;
          throw error;
        }
      });
      tail = result.catch(() => null);
      return result;
    },
  } as unknown as ProductDatabase;
  return {
    db,
    queries,
    failNextCommit() {
      failure = true;
    },
  };
}
