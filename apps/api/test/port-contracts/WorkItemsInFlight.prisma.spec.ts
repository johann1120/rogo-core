import { prismaClientStubWorkItemPortsHarness } from './WorkItemPorts.prisma-client-stub.js';
import { describeReadyToCloseContract } from './WorkItemsInFlight.contract.js';

describeReadyToCloseContract('PrismaWorkItemStore (client stub)', () =>
  Promise.resolve(prismaClientStubWorkItemPortsHarness()),
);
