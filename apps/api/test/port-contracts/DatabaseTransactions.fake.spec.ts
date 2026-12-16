import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { databaseTransactionsHarness } from '../_helpers/database-transactions.js';
import { FakePgTransactionPool } from '../_helpers/fake-pg-transactions.js';
import { databaseTransactionsContract } from './DatabaseTransactions.contract.js';

databaseTransactionsContract('PrismaPg on fake public pg protocol', () => {
  const pool = new FakePgTransactionPool();
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool, { disposeExternalPool: false }) });
  return Promise.resolve(
    databaseTransactionsHarness(prisma, 'database_runtime_fa', async () => {
      await prisma.$disconnect();
      await pool.end();
    }),
  );
});
