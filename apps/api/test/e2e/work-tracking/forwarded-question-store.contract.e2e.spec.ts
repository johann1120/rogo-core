import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { PrismaForwardedQuestionStore } from '../../../src/work-tracking/infrastructure/data/prisma/work-items/PrismaForwardedQuestionStore.js';
import { describeForwardedQuestionStore } from '../../port-contracts/ForwardedQuestionStore.contract.js';

describeForwardedQuestionStore('PostgreSQL', async () => {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  const customerId = randomUUID();
  const ids: string[] = [];
  for (const number of [1, 2]) {
    const item = await db.workItem.create({
      data: {
        clientId: randomUUID(),
        customerId,
        kind: 'request',
        number,
        title: `Request ${String(number)}`,
        description: 'Text',
        requestFields: { create: {} },
      },
    });
    ids.push(item.id);
  }
  const [first, second] = ids;
  if (!first || !second) throw new Error('Missing work items');
  return {
    store: new PrismaForwardedQuestionStore(db),
    customerId,
    workItems: [first, second],
    teardown: async () => {
      await db.workItem.deleteMany({ where: { customerId } });
      await db.$disconnect();
    },
  };
});
