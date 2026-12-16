import { describeWorkItemCompletionContract } from '../../port-contracts/WorkItemCompletion.contract.js';
import { prismaWorkItemPortsHarness } from './work-item-ports.prisma.js';

describeWorkItemCompletionContract('PrismaWorkItemStore (PostgreSQL)', () =>
  Promise.resolve(prismaWorkItemPortsHarness()),
);
