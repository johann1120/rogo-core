import { PrismaTicketWorkLinks } from '../../src/product/infrastructure/data/prisma/PrismaTicketWorkLinks.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';
import { describeTicketWorkLinks } from './TicketWorkLinks.contract.js';

describeTicketWorkLinks(
  'Prisma client stub',
  () => new PrismaTicketWorkLinks(productPrismaStub().db),
);
