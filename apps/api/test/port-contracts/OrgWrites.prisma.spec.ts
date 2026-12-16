import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { WrittenProject } from '../../src/organization/core/ports/OrgWrites.port.js';
import { PrismaOrgWrites } from '../../src/organization/infrastructure/data/prisma/PrismaOrgWrites.js';
import { describeOrgWritesContract } from './OrgWrites.contract.js';

describeOrgWritesContract('Prisma client stub', () => {
  const customerId = randomUUID(),
    productId = randomUUID(),
    otherProductId = randomUUID();
  const projects = new Map<string, WrittenProject>();
  const receipts = new Map<string, { payloadDigest: string; answer: unknown }>();
  let tail: Promise<unknown> = Promise.resolve();
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    product: {
      findFirst: ({ where }: { where: { id: string; customerId: string } }) =>
        Promise.resolve(
          where.id === productId && where.customerId === customerId ? { id: productId } : null,
        ),
    },
    project: {
      findUnique: ({ where }: { where: { productId_name: { productId: string; name: string } } }) =>
        Promise.resolve(
          structuredClone(
            [...projects.values()].find(
              (p) =>
                p.productId === where.productId_name.productId &&
                p.name === where.productId_name.name,
            ) ?? null,
          ),
        ),
      findFirst: ({ where }: { where: { id: string; product: { customerId: string } } }) => {
        const p = projects.get(where.id);
        return Promise.resolve(
          p?.customerId === where.product.customerId ? structuredClone(p) : null,
        );
      },
      create: ({ data }: { data: { productId: string; name: string } }) => {
        const p = { ...data, id: randomUUID(), customerId, version: 1 };
        projects.set(p.id, p);
        return Promise.resolve(structuredClone(p));
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: { name: string; version: { increment: number } };
      }) => {
        const p = projects.get(where.id);
        if (p === undefined) return Promise.reject(new Error('missing'));
        p.name = data.name;
        p.version += data.version.increment;
        return Promise.resolve(structuredClone(p));
      },
    },
    projectWriteReceipt: {
      findUnique: ({
        where,
      }: {
        where: { customerId_opId: { customerId: string; opId: string } };
      }) =>
        Promise.resolve(
          structuredClone(
            receipts.get(`${where.customerId_opId.customerId}:${where.customerId_opId.opId}`) ??
              null,
          ),
        ),
      create: ({
        data,
      }: {
        data: { customerId: string; opId: string; payloadDigest: string; answer: unknown };
      }) => {
        receipts.set(`${data.customerId}:${data.opId}`, structuredClone(data));
        return Promise.resolve(data);
      },
    },
  };
  const db = {
    $transaction: <T>(run: (client: typeof tx) => Promise<T>) => {
      const result = tail.then(() => run(tx));
      tail = result.catch(() => null);
      return result;
    },
  } as unknown as Pick<PrismaClient, '$transaction'>;
  return { port: new PrismaOrgWrites(db), customerId, productId, otherProductId };
});
