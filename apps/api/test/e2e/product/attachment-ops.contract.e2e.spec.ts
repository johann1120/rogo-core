import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { PrismaAttachmentOps } from '../../../src/product/infrastructure/data/prisma/PrismaAttachmentOps.js';
import { describeAttachmentOpsContract } from '../../port-contracts/AttachmentOps.contract.js';

describeAttachmentOpsContract('PostgreSQL', () => {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const customers: string[] = [];
  return {
    port: new PrismaAttachmentOps(db),
    seed: async (row) => {
      customers.push(row.customerId);
      await db.productAttachmentOp.create({
        data: {
          ...row,
          createdAt: new Date(row.createdAt),
          doneAt: row.doneAt === null ? null : new Date(row.doneAt),
        },
      });
    },
    feature: async (customerId, id, exists) => {
      customers.push(customerId);
      if (exists) {
        const projectId = crypto.randomUUID();
        const area = await db.productArea.create({
          data: { customerId, projectId, title: 'General' },
        });
        await db.productFeature.create({
          data: {
            id,
            customerId,
            productId: crypto.randomUUID(),
            projectId,
            areaId: area.id,
            title: 'Contract feature',
          },
        });
      } else await db.productFeature.deleteMany({ where: { id, customerId } });
    },
    teardown: async () => {
      await db.productAttachmentOp.deleteMany({ where: { customerId: { in: customers } } });
      await db.productFeature.deleteMany({ where: { customerId: { in: customers } } });
      await db.productArea.deleteMany({ where: { customerId: { in: customers } } });
      await db.productReceipt.deleteMany({ where: { customerId: { in: customers } } });
      await db.$disconnect();
    },
  };
});
