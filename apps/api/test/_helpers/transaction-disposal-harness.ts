import { PrismaClient } from '@prisma/client';
import type pg from 'pg';
import { SafePrismaPg } from '../../src/shared/infrastructure/data/prisma/SafePrismaPg.js';
import type { TransactionDisposalHarness } from '../port-contracts/TransactionDisposal.contract.js';
import type { DisposalPgControls } from './transaction-disposal-pg.js';

export async function disposalHarness(
  pool: pg.Pool,
  controls: DisposalPgControls,
  schema: string,
  cleanup: () => Promise<void>,
): Promise<TransactionDisposalHarness> {
  if (!/^transaction_disposal_[a-f0-9]+$/.test(schema))
    throw new Error('Invalid isolated fixture schema');
  const factory = new SafePrismaPg(pool, { disposeExternalPool: false });
  const adapter = await factory.connect();
  const prisma = new PrismaClient({ adapter: factory });
  return {
    adapter,
    prisma,
    events: controls.events,
    write: async (tx, value) => {
      await tx.executeRaw({
        sql: `INSERT INTO "${schema}"."probe" (value) VALUES ($1::int)`,
        args: [value],
        argTypes: [{ scalarType: 'int', arity: 'scalar' }],
      });
    },
    values: async () => {
      const answer = await pool.query({
        text: `SELECT value FROM "${schema}"."probe" ORDER BY value`,
        rowMode: 'array',
      });
      return (answer.rows as number[][]).map((row) => row[0] ?? 0);
    },
    waiting: () => pool.waitingCount,
    hold: async () => {
      const client = await pool.connect();
      return () => {
        client.release();
      };
    },
    failRollback: () => {
      controls.failRollback();
    },
    breakConnection: () => {
      controls.breakActiveClient();
    },
    blockRollback: () => controls.blockRollback(),
    closeFactory: () => factory.close(),
    close: async () => {
      try {
        await prisma.$disconnect();
        await factory.close();
        await cleanup();
      } finally {
        await pool.end();
      }
    },
  };
}
