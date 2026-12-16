// The customer of a repository, kept for 60 s by the Prisma org directory
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b): org writes are
// in the frozen org feature, which tells nobody, so a repository moved to
// another customer moves its work within a minute. Over a stubbed client; the
// query itself is proved by the contract on the e2e database.

import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { PrismaOrgDirectory } from '../../../src/organization/infrastructure/data/prisma/PrismaOrgDirectory.js';

function stub(owners: Map<string, string>) {
  const reads: string[] = [];
  const prisma = {
    repository: {
      findUnique: ({ where }: { where: { id: string } }) => {
        reads.push(where.id);
        const customerId = owners.get(where.id);
        return Promise.resolve(
          customerId === undefined ? null : { project: { product: { customerId } } },
        );
      },
    },
  } as unknown as PrismaClient;
  return { prisma, reads };
}

describe('PrismaOrgDirectory.customerOfRepository', () => {
  it('reads a repository once a minute, and sees it moved after', async () => {
    const owners = new Map([['repo-1', 'customer-a']]);
    const { prisma, reads } = stub(owners);
    let now = 1_000_000;
    const directory = new PrismaOrgDirectory(prisma, () => now);

    expect(await directory.customerOfRepository('repo-1')).toBe('customer-a');
    owners.set('repo-1', 'customer-b');
    now += 59_999;
    expect(await directory.customerOfRepository('repo-1')).toBe('customer-a');
    expect(reads).toEqual(['repo-1']);

    now += 1;
    expect(await directory.customerOfRepository('repo-1')).toBe('customer-b');
    expect(reads).toEqual(['repo-1', 'repo-1']);
  });

  it('keeps an unknown repository as unknown for the minute too', async () => {
    const { prisma, reads } = stub(new Map());
    const directory = new PrismaOrgDirectory(prisma, () => 0);
    expect(await directory.customerOfRepository('nope')).toBeNull();
    expect(await directory.customerOfRepository('nope')).toBeNull();
    expect(reads).toEqual(['nope']);
  });
});

it('does a fresh ownership lookup for a permission even when the old routing cache is warm', async () => {
  let product = { id: 'a', customerId: 'cust-a', customer: { clientId: 'client-a' } };
  const directory = new PrismaOrgDirectory({
    repository: {
      findUnique: () => Promise.resolve({ project: { id: 'p', product } }),
    },
  } as unknown as PrismaClient);
  expect(await directory.customerOfRepository('repo')).toBe('cust-a');
  expect(await directory.placeOf('repository', 'repo')).toEqual({
    clientId: 'client-a',
    customerId: 'cust-a',
    productId: 'a',
    projectId: 'p',
  });
  product = { id: 'b', customerId: 'cust-b', customer: { clientId: 'client-b' } };
  expect(await directory.placeOf('repository', 'repo')).toEqual({
    clientId: 'client-b',
    customerId: 'cust-b',
    productId: 'b',
    projectId: 'p',
  });
});

it('limits repository names in the query to granted projects within the requested customer', async () => {
  const findMany = vi.fn(() => Promise.resolve([]));
  const directory = new PrismaOrgDirectory({
    repository: { findMany },
  } as unknown as PrismaClient);
  expect(await directory.repositoriesIn([], 'customer')).toEqual([]);
  expect(findMany).not.toHaveBeenCalled();
  await directory.repositoriesIn([{ kind: 'project', id: 'granted' }], 'customer');
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        isActive: true,
        project: { isActive: true, product: { customerId: 'customer', isActive: true } },
        OR: [
          { projectId: { in: ['granted'] } },
          { project: { productId: { in: [] } } },
          { project: { product: { customerId: { in: [] } } } },
          { project: { product: { customer: { clientId: { in: [] } } } } },
        ],
      },
    }),
  );
});

it('selects ancestor ids without loading their names or unrelated projects', async () => {
  const client = vi.fn(() => Promise.resolve([]));
  const customer = vi.fn(() => Promise.resolve([]));
  const product = vi.fn(() => Promise.resolve([]));
  const directory = new PrismaOrgDirectory({
    client: { findMany: client },
    customer: { findMany: customer },
    product: { findMany: product },
  } as unknown as PrismaClient);
  const places = [{ kind: 'project', id: 'one' }] as const;
  await directory.clients(places);
  await directory.customers('client', places);
  await directory.products('customer', places);
  for (const find of [client, customer, product]) {
    expect(find).toHaveBeenCalledTimes(2);
    expect(find).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({ isActive: true }),
        select: expect.objectContaining({ name: true }),
      }),
    );
    expect(find).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({ NOT: expect.any(Object) }),
        select: expect.not.objectContaining({ name: true }),
      }),
    );
  }
  expect(product).toHaveBeenLastCalledWith(
    expect.objectContaining({
      select: expect.objectContaining({
        projects: expect.objectContaining({ where: { isActive: true, id: { in: ['one'] } } }),
      }),
    }),
  );
});
