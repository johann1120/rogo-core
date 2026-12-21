import { PrismaRequestHolds } from '../../src/product/infrastructure/data/prisma/PrismaRequestHolds.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';
import { describeRequestHolds } from './RequestHolds.contract.js';

describeRequestHolds('Prisma client stub', () => new PrismaRequestHolds(productPrismaStub().db));
