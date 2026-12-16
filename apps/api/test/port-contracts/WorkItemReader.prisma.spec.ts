import { prismaClientStubWorkItemPortsHarness } from './WorkItemPorts.prisma-client-stub.js';
import { describeWorkItemReaderContract } from './WorkItemReader.contract.js';

describeWorkItemReaderContract('PrismaWorkItemStore (client stub)', () =>
  Promise.resolve(prismaClientStubWorkItemPortsHarness()),
);
