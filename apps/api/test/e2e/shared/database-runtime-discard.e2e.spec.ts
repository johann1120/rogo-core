import pg from 'pg';
import { expect, it } from 'vitest';
import { DatabaseRuntime } from '../../../src/shared/infrastructure/data/prisma/DatabaseRuntime.js';

it('rolls back a bare discard through the runtime before reusing the connection', async () => {
  const runtime = new DatabaseRuntime({
    connectionString:
      process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo',
    processName: 'discard-characterization',
    applicationPoolMax: 1,
  });
  const adapter = await runtime.adapterFactory.connect();
  try {
    const transaction = await adapter.startTransaction();
    await transaction.rollback();
    await adapter.queryRaw({ sql: 'SELECT 1', args: [], argTypes: [] });
    const next = await adapter.startTransaction('SERIALIZABLE');
    const result = await next.queryRaw({
      sql: 'SHOW transaction_isolation',
      args: [],
      argTypes: [],
    });
    expect(result.rows).toEqual([['serializable']]);
    await next.rollback();
  } finally {
    await adapter.dispose();
    await runtime.close();
  }
});

it('cleans a transaction acquired after Prisma maxWait without poisoning its next borrower', async () => {
  const pools: pg.Pool[] = [];
  const runtime = new DatabaseRuntime(
    {
      connectionString:
        process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo',
      processName: 'late-start-proof',
      applicationPoolMax: 1,
    },
    {
      pool: (config) => {
        const pool = new pg.Pool(config);
        pools.push(pool);
        return pool;
      },
    },
  );
  try {
    await runtime.start();
    const application = pools[0];
    if (application === undefined) throw new Error('Missing application pool');
    const held = await application.connect();
    try {
      await expect(
        runtime.prisma.$transaction(() => Promise.resolve('never'), { maxWait: 20, timeout: 2000 }),
      ).rejects.toThrow(/Unable to start a transaction/);
    } finally {
      held.release();
    }
    // This borrower would turn the leaked BEGIN into the original E17 failure.
    await runtime.prisma.$queryRaw`SELECT 1`;
    const isolation = await runtime.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          { transaction_isolation: string }[]
        >`SHOW transaction_isolation`;
        return rows[0]?.transaction_isolation;
      },
      { isolationLevel: 'Serializable' },
    );
    expect(isolation).toBe('serializable');
    expect(application.waitingCount).toBe(0);
  } finally {
    await runtime.close();
  }
});

it('preserves supported PrismaPg query/result conversions inside an owned transaction', async () => {
  const runtime = new DatabaseRuntime({
    connectionString:
      process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo',
    processName: 'codec-proof',
    applicationPoolMax: 1,
  });
  try {
    const rows = await runtime.prisma.$transaction(
      (tx) => tx.$queryRaw<
        {
          big: bigint;
          when: Date;
          data: { nested: string[] };
          bytes: Uint8Array;
          values: number[];
        }[]
      >`SELECT 9007199254740993::bigint AS big, TIMESTAMPTZ '2026-11-12 00:00:00+00' AS when,
      '{"nested":["snow","雪"]}'::jsonb AS data, decode('00ff0a', 'hex') AS bytes, ARRAY[1,2,3]::int[] AS values`,
    );
    expect(rows[0]).toEqual({
      big: 9_007_199_254_740_993n,
      when: new Date('2026-11-12T00:00:00Z'),
      data: { nested: ['snow', '雪'] },
      bytes: new Uint8Array([0, 255, 10]),
      values: [1, 2, 3],
    });
  } finally {
    await runtime.close();
  }
});
