import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { PrismaSiteMessageLedger } from '../../../src/agent-execution/infrastructure/data/prisma/PrismaSiteMessageLedger.js';
import { describeSiteMessageLedger } from '../../port-contracts/SiteMessageLedger.contract.js';

describeSiteMessageLedger('PostgreSQL', () => {
  const db = new PrismaClient({
    adapter: new PrismaPg({
      connectionString:
        process.env['E2E_DATABASE_URL'] ??
        'postgresql://rogo:rogo@localhost:19403/rogo?schema=public',
    }),
  });
  return {
    ledger: new PrismaSiteMessageLedger(db),
    teardown: async (conversationIds) => {
      await db.siteConversationMessage.deleteMany({
        where: { conversationId: { in: conversationIds } },
      });
      await db.$disconnect();
    },
  };
});
