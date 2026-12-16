import { randomUUID } from 'node:crypto';
import { describeAreaStoreContract } from './AreaStore.contract.js';
import { prismaProductStores } from './product-stores.prisma.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';

describeAreaStoreContract('Prisma client stub', () => {
  const stub = productPrismaStub();
  return prismaProductStores(stub.db, randomUUID(), randomUUID(), () => {
    stub.failNextCommit();
  });
});
