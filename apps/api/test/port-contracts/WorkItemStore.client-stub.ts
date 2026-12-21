// Prisma query stub for the published work-item reads and creation receipts.
// Uses the real PrismaWorkItemStore and real kind-fields adapters, never a port fake.
import { randomUUID } from 'node:crypto';
import type {
  Prisma,
  PrismaClient,
  WorkItem,
  WorkItemChangeRequest,
  WorkItemCreateReceipt,
} from '@prisma/client';

interface ProjectTest {
  projectId: string | { in: string[] };
}
function matchesProject(test: ProjectTest, id: string) {
  return typeof test.projectId === 'string'
    ? test.projectId === id
    : test.projectId.in.includes(id);
}
interface Where {
  createdAt?: { gte: Date };
  customerId?: string;
  OR?: Where[];
  id?: string | { in?: string[]; notIn?: string[] };
  initiativeId?: string;
  projects?: { some?: ProjectTest; every?: ProjectTest };
  changeRequestLinks?: { none: object };
}
interface Row extends WorkItem {
  projects: { projectId: string }[];
  functionalAreas: { repositoryId: string; functionalAreaId: string; position: number }[];
}
interface State {
  items: Row[];
  links: WorkItemChangeRequest[];
  receipts: WorkItemCreateReceipt[];
  counters: Map<string, number>;
  fields: Map<string, Map<string, Record<string, unknown>>>;
}
export function workItemStoreClientStub() {
  let state: State = { items: [], links: [], receipts: [], counters: new Map(), fields: new Map() };
  let tail: Promise<unknown> = Promise.resolve();
  let failNextReceipt = false;
  const matches = (row: Row, where: Where): boolean =>
    (where.createdAt === undefined || row.createdAt >= where.createdAt.gte) &&
    (where.OR === undefined || where.OR.some((condition) => matches(row, condition))) &&
    row.customerId === (where.customerId ?? row.customerId) &&
    (typeof where.id === 'string'
      ? row.id === where.id
      : (where.id?.in?.includes(row.id) ?? true) &&
        !(where.id?.notIn?.includes(row.id) ?? false)) &&
    (where.initiativeId === undefined || row.initiativeId === where.initiativeId) &&
    (where.projects?.some === undefined ||
      row.projects.some(
        (project) => where.projects?.some && matchesProject(where.projects.some, project.projectId),
      )) &&
    (where.projects?.every === undefined ||
      row.projects.every(
        (project) =>
          where.projects?.every && matchesProject(where.projects.every, project.projectId),
      )) &&
    (where.changeRequestLinks === undefined ||
      !state.links.some((link) => link.workItemId === row.id));
  const rows = (where: Where) =>
    state.items
      .filter((row) => matches(row, where))
      .map((row) => ({
        ...structuredClone(row),
        projects: structuredClone(row.projects).toSorted((a, b) =>
          a.projectId.localeCompare(b.projectId),
        ),
      }));
  const find = ({ where }: { where: Where }) => Promise.resolve(rows(where)[0] ?? null);
  const fields = (name: string) => {
    const table = () => {
      let result = state.fields.get(name);
      if (result === undefined) {
        result = new Map();
        state.fields.set(name, result);
      }
      return result;
    };
    return {
      findUnique: ({ where }: { where: { workItemId: string } }) =>
        Promise.resolve(structuredClone(table().get(where.workItemId) ?? null)),
      findMany: ({ where }: { where: { workItemId: { in: string[] } } }) =>
        Promise.resolve(
          structuredClone(
            [...table().values()].filter((row) =>
              where.workItemId.in.includes(String(row['workItemId'])),
            ),
          ),
        ),
      upsert: ({
        where,
        create,
        update,
      }: {
        where: { workItemId: string };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        const existing = table().get(where.workItemId);
        const row =
          existing === undefined
            ? structuredClone(create)
            : { ...existing, ...structuredClone(update) };
        table().set(where.workItemId, row);
        return Promise.resolve(structuredClone(row));
      },
      deleteMany: ({ where }: { where: { workItemId: string } }) =>
        Promise.resolve({ count: table().delete(where.workItemId) ? 1 : 0 }),
    };
  };
  const tx = {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      const key = values[0];
      if (typeof key !== 'string') throw new Error('No query key');
      if (sql.includes('INSERT INTO work_tracking.counters')) {
        const last = (state.counters.get(key) ?? 0) + 1;
        state.counters.set(key, last);
        return Promise.resolve([{ last }]);
      }
      if (sql.includes('SELECT customer_id')) {
        const row = state.items.find((item) => item.id === key);
        return Promise.resolve(
          row === undefined
            ? []
            : [
                {
                  customer_id: row.customerId,
                  kind: row.kind,
                  status: row.status,
                  updated_at: row.updatedAt,
                },
              ],
        );
      }
      return Promise.resolve([]);
    },
    workItem: {
      findFirst: find,
      findUnique: find,
      findMany: ({ where }: { where: Where }) => Promise.resolve(rows(where)),
      create: ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          initiativeId: null,
          reopenedAt: null,
          ...structuredClone(data),
          id: randomUUID(),
          projects: [],
          functionalAreas: [],
        } as unknown as Row;
        state.items.push(row);
        return Promise.resolve(structuredClone(row));
      },
      update: ({ where, data }: { where: { id: string }; data: Partial<WorkItem> }) => {
        const row = state.items.find((item) => item.id === where.id);
        if (row === undefined) throw new Error('No work item');
        Object.assign(row, structuredClone(data));
        return Promise.resolve(structuredClone(row));
      },
      updateMany: ({
        where,
        data,
      }: {
        where: Where & { updatedAt?: Date };
        data: Partial<WorkItem>;
      }) => {
        const found = state.items.filter(
          (row) =>
            matches(row, where) &&
            (where.updatedAt === undefined ||
              where.updatedAt.getTime() === row.updatedAt.getTime()),
        );
        for (const row of found) Object.assign(row, structuredClone(data));
        return Promise.resolve({ count: found.length });
      },
    },
    workItemProject: {
      deleteMany: ({ where }: { where: { workItemId: string } }) => {
        const row = state.items.find((item) => item.id === where.workItemId);
        if (row !== undefined) row.projects = [];
        return Promise.resolve({ count: 0 });
      },
      createMany: ({ data }: { data: { workItemId: string; projectId: string }[] }) => {
        for (const value of data) {
          const row = state.items.find((item) => item.id === value.workItemId);
          row?.projects.push({ projectId: value.projectId });
        }
        return Promise.resolve({ count: data.length });
      },
    },
    workItemFunctionalArea: {
      deleteMany: ({ where }: { where: { workItemId: string } }) => {
        const row = state.items.find((item) => item.id === where.workItemId);
        if (row !== undefined) row.functionalAreas = [];
        return Promise.resolve({ count: 0 });
      },
      createMany: ({
        data,
      }: {
        data: {
          workItemId: string;
          repositoryId: string;
          functionalAreaId: string;
          position: number;
        }[];
      }) => {
        for (const { workItemId, ...area } of data) {
          state.items.find((item) => item.id === workItemId)?.functionalAreas.push(area);
        }
        return Promise.resolve({ count: data.length });
      },
    },
    workItemInitiative: fields('initiative'),
    workItemEpic: fields('epic'),
    workItemRequest: fields('request'),
    workItemBug: fields('bug'),
    workItemTechDebt: fields('tech_debt'),
    workItemCreateReceipt: {
      findFirst: ({ where }: { where: { customerId: string; workItemId: string } }) =>
        Promise.resolve(
          state.receipts.find(
            (row) => row.customerId === where.customerId && row.workItemId === where.workItemId,
          ) ?? null,
        ),
      findUnique: ({
        where,
      }: {
        where: { customerId_opId: { customerId: string; opId: string } };
      }) =>
        Promise.resolve(
          structuredClone(
            state.receipts.find(
              (row) =>
                row.customerId === where.customerId_opId.customerId &&
                row.opId === where.customerId_opId.opId,
            ) ?? null,
          ),
        ),
      create: ({ data }: { data: Omit<WorkItemCreateReceipt, 'createdAt'> }) => {
        if (failNextReceipt) {
          failNextReceipt = false;
          throw new Error('receipt insert failed');
        }
        const row = { ...structuredClone(data), createdAt: new Date() };
        state.receipts.push(row);
        return Promise.resolve(structuredClone(row));
      },
    },
    workItemChangeRequest: {
      findUnique: ({ where }: { where: { changeRequestId: string } }) => {
        const row = state.links.find((link) => link.changeRequestId === where.changeRequestId);
        return Promise.resolve(
          row === undefined
            ? null
            : {
                ...structuredClone(row),
                workItem: state.items.find((item) => item.id === row.workItemId),
              },
        );
      },
      findMany: ({
        where,
      }: {
        where: {
          workItem?: Where;
          workItemId?: string | { in: string[] };
          changeRequestId?: { in: string[] };
        };
      }) =>
        Promise.resolve(
          structuredClone(
            state.links.filter(
              (link) =>
                (where.workItem === undefined ||
                  state.items.some(
                    (item) => item.id === link.workItemId && matches(item, where.workItem ?? {}),
                  )) &&
                (typeof where.workItemId === 'string'
                  ? link.workItemId === where.workItemId
                  : (where.workItemId?.in.includes(link.workItemId) ?? true)) &&
                (where.changeRequestId?.in.includes(link.changeRequestId) ?? true),
            ),
          ),
        ),
      create: ({ data }: { data: Omit<WorkItemChangeRequest, 'createdAt' | 'planVersion'> }) => {
        const row = { ...structuredClone(data), createdAt: new Date(), planVersion: null };
        state.links.push(row);
        return Promise.resolve(structuredClone(row));
      },
    },
    changeRequestOrder: { findMany: () => Promise.resolve([]) },
    epicPlan: { findMany: () => Promise.resolve([]), findFirst: () => Promise.resolve(null) },
  };
  const client = {
    ...tx,
    $transaction: <T>(act: (tx: Prisma.TransactionClient) => Promise<T>) => {
      const result = tail.then(async () => {
        const before = structuredClone(state);
        try {
          return await act(tx as unknown as Prisma.TransactionClient);
        } catch (error) {
          state = before;
          throw error;
        }
      });
      tail = result.catch(() => null);
      return result;
    },
  } as unknown as PrismaClient;
  return {
    failReceipt: () => {
      failNextReceipt = true;
    },
    client,
    reset: (customerIds: string[]) => {
      const ids = new Set(
        state.items.filter((row) => customerIds.includes(row.customerId)).map((row) => row.id),
      );
      state.items = state.items.filter((row) => !ids.has(row.id));
      state.links = state.links.filter((row) => !ids.has(row.workItemId));
      state.receipts = state.receipts.filter((row) => !customerIds.includes(row.customerId));
      for (const customerId of customerIds) state.counters.delete(customerId);
      return Promise.resolve();
    },
  };
}
