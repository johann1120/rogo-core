import { describeWorkItemCreatorContract } from '../../port-contracts/WorkItemCreator.contract.js';
import { prismaWorkItemPortsHarness } from './work-item-ports.prisma.js';

describeWorkItemCreatorContract('PrismaWorkItemStore (PostgreSQL)', () =>
  Promise.resolve(prismaWorkItemPortsHarness()),
);
