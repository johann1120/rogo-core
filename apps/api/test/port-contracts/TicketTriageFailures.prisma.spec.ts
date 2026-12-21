import { PrismaTicketTriageFailures } from '../../src/product/infrastructure/data/prisma/PrismaTicketTriageFailures.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';
import { describeTicketTriageFailures } from './TicketTriageFailures.contract.js';

describeTicketTriageFailures(
  'Prisma client stub',
  () => new PrismaTicketTriageFailures(productPrismaStub().db),
);
