import { PrismaAreaSynchronizationStore } from '../../src/product/infrastructure/data/prisma/PrismaAreaSynchronizationStore.js';
import { describeAreaSynchronizationStore } from './AreaSynchronizationStore.contract.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';

describeAreaSynchronizationStore(
  'Prisma client stub',
  () => new PrismaAreaSynchronizationStore(productPrismaStub().db),
);
