import { PrismaTicketTriageStore } from '../../src/product/infrastructure/data/prisma/PrismaTicketTriageStore.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';
import { describeTicketTriageStoreContract } from './TicketTriageStore.contract.js';

describeTicketTriageStoreContract('Prisma client stub', () => ({
  port: new PrismaTicketTriageStore(productPrismaStub().db),
}));
