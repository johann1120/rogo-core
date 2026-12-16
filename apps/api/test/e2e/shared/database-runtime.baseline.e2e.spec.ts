import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { databaseTransactionsHarness } from '../../_helpers/database-transactions.js';
import { databaseTransactionsContract } from '../../port-contracts/DatabaseTransactions.contract.js';

const connectionString =
  process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo?schema=public';

// Baseline deliberately retains the original composition from wiring.ts.
databaseTransactionsContract('original PrismaPg composition on PostgreSQL', async () => {
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  const table = `database_runtime_${randomUUID().replaceAll('-', '')}`;
  await prisma.$executeRawUnsafe(`CREATE SCHEMA "${table}"`);
  await prisma.$executeRawUnsafe(`CREATE TABLE "${table}"."probe" (value int NOT NULL)`);
  return databaseTransactionsHarness(prisma, table, async () => {
    try {
      await prisma.$executeRawUnsafe(`DROP SCHEMA "${table}" CASCADE`);
    } finally {
      await prisma.$disconnect();
    }
  });
});

describe('legacy E17 public adapter discard characterization', () => {
  it('reproduces a transaction left open by late bare rollback disposal', async () => {
    const adapter = await new PrismaPg({ connectionString, max: 1 }).connect();
    try {
      const transaction = await adapter.startTransaction();
      await transaction.rollback();
      // A first query consumes the statement before the isolation change,
      // matching the next borrower that observed an idle-in-transaction client.
      await adapter.queryRaw({ sql: 'SELECT 1', args: [], argTypes: [] });
      await expect(adapter.startTransaction('SERIALIZABLE')).rejects.toThrow(
        /SET TRANSACTION ISOLATION LEVEL must be called before any query/,
      );
    } finally {
      await adapter.dispose();
    }
  });
});
