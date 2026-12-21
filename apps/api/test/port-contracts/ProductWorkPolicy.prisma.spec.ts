import { PrismaProductWorkPolicy } from '../../src/product/infrastructure/data/prisma/PrismaProductWorkPolicy.js';
import { describeProductWorkPolicy } from './ProductWorkPolicy.contract.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';

describeProductWorkPolicy(
  'Prisma client stub',
  () => new PrismaProductWorkPolicy(productPrismaStub().db),
);
