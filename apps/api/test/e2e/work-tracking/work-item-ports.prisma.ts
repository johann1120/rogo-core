import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import type { CrProgressProjection } from '../../../src/change-requests/core/ports/CrStateReader.port.js';
import {
  bugFieldsStore,
  epicFieldsStore,
  initiativeFieldsStore,
  requestFieldsStore,
  techDebtFieldsStore,
} from '../../../src/work-tracking/infrastructure/data/prisma/work-items/kind-fields.js';
import { PrismaWorkItemStore } from '../../../src/work-tracking/infrastructure/data/prisma/work-items/PrismaWorkItemStore.js';
import type { WorkItemPortsHarness } from '../../port-contracts/WorkItemPorts.harness.js';

export function prismaWorkItemPortsHarness(): WorkItemPortsHarness {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const store = new PrismaWorkItemStore(
    prisma,
    {
      initiative: initiativeFieldsStore,
      epic: epicFieldsStore,
      request: requestFieldsStore,
      bug: bugFieldsStore,
      tech_debt: techDebtFieldsStore,
    },
    () => Promise.resolve(new Map<string, CrProgressProjection>()),
  );
  return {
    store,
    reset: async (customerIds) => {
      const workItemWhere = { customerId: { in: customerIds } };
      const items = await prisma.workItem.findMany({ where: workItemWhere, select: { id: true } });
      const ids = items.map((item) => item.id);
      const links = await prisma.workItemChangeRequest.findMany({
        where: { workItemId: { in: ids } },
        select: { changeRequestId: true },
      });
      const changeRequestIds = links.map((link) => link.changeRequestId);
      await prisma.$transaction([
        prisma.changeRequestOrder.deleteMany({
          where: {
            OR: [
              { changeRequestId: { in: changeRequestIds } },
              { afterId: { in: changeRequestIds } },
            ],
          },
        }),
        prisma.workItemOrder.deleteMany({
          where: { OR: [{ workItemId: { in: ids } }, { afterWorkItemId: { in: ids } }] },
        }),
        prisma.workItemChangeRequest.deleteMany({ where: { workItemId: { in: ids } } }),
        prisma.epicPlan.deleteMany({ where: { workItemId: { in: ids } } }),
        prisma.workItemCreateReceipt.deleteMany({ where: workItemWhere }),
        prisma.workItem.deleteMany({ where: workItemWhere }),
        prisma.workItemCounter.deleteMany({ where: workItemWhere }),
      ]);
    },
    teardown: () => prisma.$disconnect(),
  };
}
