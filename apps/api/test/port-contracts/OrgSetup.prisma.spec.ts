import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { PrismaOrgSetup } from '../../src/organization/infrastructure/data/prisma/PrismaOrgSetup.js';
import { describeOrgSetupContract } from './OrgSetup.contract.js';

type Row = { id: string; name: string } & Record<string, string>;

function table() {
  const rows = new Map<string, Row>();
  const matches = (row: Row, where: Record<string, string>) =>
    Object.entries(where).every(([key, value]) => new Map(Object.entries(row)).get(key) === value);
  return {
    findUnique: ({ where }: { where: { id: string } }) =>
      Promise.resolve(structuredClone(rows.get(where.id) ?? null)),
    findFirst: ({ where }: { where: Record<string, string> }) =>
      Promise.resolve(structuredClone([...rows.values()].find((r) => matches(r, where)) ?? null)),
    create: ({ data }: { data: Record<string, string> }) => {
      const row = { ...data, id: randomUUID() } as Row;
      rows.set(row.id, row);
      return Promise.resolve(structuredClone(row));
    },
  };
}

describeOrgSetupContract('Prisma client stub', () => {
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    client: table(),
    customer: table(),
    product: table(),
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
