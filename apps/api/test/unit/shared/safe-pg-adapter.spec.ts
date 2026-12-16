import { DriverAdapterError } from '@prisma/driver-adapter-utils';
import { expect, it, vi } from 'vitest';
import { SafePrismaPg } from '../../../src/shared/infrastructure/data/prisma/SafePrismaPg.js';
import { FakePgTransactionPool } from '../../_helpers/fake-pg-transactions.js';

it('converts a synchronous public acquisition failure through the pinned PrismaPg error codec', async () => {
  const pool = new FakePgTransactionPool();
  const factory = new SafePrismaPg(pool);
  const adapter = await factory.connect();
  const failure = Object.assign(new Error('connect ECONNREFUSED'), {
    code: 'ECONNREFUSED',
    syscall: 'connect',
    errno: -61,
    address: '127.0.0.1',
    port: 5432,
  });
  vi.spyOn(pool, 'connect').mockImplementation(() => {
    throw failure;
  });
  try {
    await expect(adapter.startTransaction()).rejects.toBeInstanceOf(DriverAdapterError);
    await expect(adapter.startTransaction()).rejects.toMatchObject({
      cause: { kind: 'DatabaseNotReachable' },
    });
  } finally {
    await factory.close();
    await pool.end();
  }
});
