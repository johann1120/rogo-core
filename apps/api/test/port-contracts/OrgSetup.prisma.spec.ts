import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { PrismaOrgSetup } from '../../src/organization/infrastructure/data/prisma/PrismaOrgSetup.js';
import { describeOrgSetupContract } from './OrgSetup.contract.js';

type Row = Record<string, unknown> & { id: string };
type Where = Record<string, unknown>;

const PARENT: ReadonlyMap<string, string> = new Map([
  ['client', 'clientId'],
  ['customer', 'customerId'],
  ['product', 'productId'],
  ['project', 'projectId'],
  ['repository', 'repositoryId'],
]);

function tables() {
  const all = new Map<string, Map<string, Row>>();
  const rowsOf = (name: string) => {
    const rows = all.get(name) ?? new Map<string, Row>();
    all.set(name, rows);
    return rows;
  };
  const matches = (row: Row, where: Where): boolean =>
    Object.entries(where).every(([key, wanted]) => {
      if (key === 'OR') return (wanted as Where[]).some((one) => matches(row, one));
      const fields = new Map(Object.entries(row));
      if (wanted === null || typeof wanted !== 'object')
        return (fields.get(key) ?? null) === wanted;
      const parent = rowsOf(key).get(String(fields.get(PARENT.get(key) ?? '')));
      return parent !== undefined && matches(parent, wanted as Where);
    });
  const drop = (name: string, id: string) => {
    rowsOf(name).delete(id);
    const link = PARENT.get(name);
    if (link === undefined) return;
    for (const [child, rows] of all)
      for (const row of rows.values())
        if (new Map(Object.entries(row)).get(link) === id) drop(child, row.id);
  };
  return (name: string) => {
    const find = (where: Where) =>
      structuredClone([...rowsOf(name).values()].find((row) => matches(row, where)) ?? null);
    return {
      findUnique: ({ where }: { where: Where }) => Promise.resolve(find(where)),
      findUniqueOrThrow: ({ where }: { where: Where }) => Promise.resolve(find(where)),
      findFirst: ({ where }: { where: Where }) => Promise.resolve(find(where)),
      count: ({ where }: { where: Where }) =>
        Promise.resolve([...rowsOf(name).values()].filter((row) => matches(row, where)).length),
      create: ({ data }: { data: Where }) => {
        const row = { description: null, isActive: true, ...data, id: randomUUID() };
        rowsOf(name).set(row.id, row);
        return Promise.resolve(structuredClone(row));
      },
      update: ({
        where,
        data,
        select,
      }: {
        where: { id: string };
        data: Where;
        select: Record<string, true>;
      }) => {
        const row = { ...rowsOf(name).get(where.id), ...data, id: where.id };
        rowsOf(name).set(where.id, row);
        return Promise.resolve(
          Object.fromEntries(Object.entries(row).filter(([key]) => key in select)),
        );
      },
      delete: ({ where }: { where: { id: string } }) => {
        drop(name, where.id);
        return Promise.resolve(null);
      },
    };
  };
}

describeOrgSetupContract('Prisma client stub', () => {
  const table = tables();
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    client: table('client'),
    customer: table('customer'),
    product: table('product'),
    project: table('project'),
    repository: table('repository'),
    changeRequest: table('changeRequest'),
    activityAgent: table('activityAgent'),
    site: table('site'),
    personGrant: table('personGrant'),
  };
  let tail: Promise<unknown> = Promise.resolve();
  const db = {
    $transaction: <T>(run: (client: typeof tx) => Promise<T>) => {
      const result = tail.then(() => run(tx));
      tail = result.catch(() => null);
      return result;
    },
  } as unknown as Pick<PrismaClient, '$transaction'>;
  return new PrismaOrgSetup(db);
});
