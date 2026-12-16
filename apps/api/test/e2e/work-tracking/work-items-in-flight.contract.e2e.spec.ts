import { describeWorkItemsInFlightContract } from '../../port-contracts/WorkItemsInFlight.contract.js';
import { prismaWorkItemPortsHarness } from './work-item-ports.prisma.js';

describeWorkItemsInFlightContract('PrismaWorkItemStore (PostgreSQL)', () =>
  Promise.resolve(prismaWorkItemPortsHarness()),
);
