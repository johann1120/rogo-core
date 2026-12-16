import { describeWorkItemReaderContract } from '../../port-contracts/WorkItemReader.contract.js';
import { prismaWorkItemPortsHarness } from './work-item-ports.prisma.js';

describeWorkItemReaderContract('PrismaWorkItemStore (PostgreSQL)', () =>
  Promise.resolve(prismaWorkItemPortsHarness()),
);
