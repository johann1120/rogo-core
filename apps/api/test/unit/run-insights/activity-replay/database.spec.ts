import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import {
  restoreReplay,
  trialDatabase,
} from '../../../../src/change-requests/infrastructure/data/prisma/PrismaCrStoreReplay.js';
import { replayFixture } from './database-fixture.js';

function transaction(override: Record<string, unknown> = {}, count = 0) {
  const id = randomUUID();
  const role = trialDatabase(id);
  const createMany = vi.fn();
  const tx = {
    $queryRaw: vi
      .fn()
      .mockResolvedValue([
        { db: role, role, marker: id, owned: true, restricted: true, ...override },
      ]),
    changeRequest: { count: vi.fn().mockResolvedValue(count) },
    client: { createMany },
  };
  const prisma = {
    $transaction: (run: (db: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as PrismaClient;
  const { start, parents, paths } = replayFixture();
  return { run: () => restoreReplay(prisma, id, start, paths), createMany, start, parents };
}
it.each([
  { db: 'rogo' },
  { role: 'postgres' },
  { restricted: false },
  { owned: false },
  { marker: null },
])('refuses foreign or privileged databases before writes %o', async (extra) => {
  const { run, createMany } = transaction(extra);
  await expect(run()).rejects.toThrow('isolated');
  expect(createMany).not.toHaveBeenCalled();
});
it('rejects preexisting data even with the right trial identifier', async () => {
  const { run, createMany } = transaction({}, 1);
  await expect(run()).rejects.toThrow('empty');
  expect(createMany).not.toHaveBeenCalled();
});
it('refuses changed retained bytes, foreign parents, or a missing placement before restoration', async () => {
  const changed = transaction();
  changed.parents.documents.contents = { other: 'original input' };
  await expect(changed.run()).rejects.toThrow('retained document');
  const foreign = transaction();
  foreign.parents.product.customerId = randomUUID();
  await expect(foreign.run()).rejects.toThrow('Foreign');
  const missing = transaction();
  const attempt = missing.start.attempts[0];
  if (!attempt) throw new Error('Expected prior attempt');
  delete attempt.placement;
  await expect(missing.run()).rejects.toThrow();
});
