// The Prisma setting-overrides adapter's per-process cache (_plans/settings-registry/
// settings-registry.md, 2.3 and 2.4): the table is read once per 30 s and again after the
// process's own write; another process, with its own cache, sees a set and a reset only once its
// TTL runs out. Over an in-memory table standing in for Postgres; the store's semantics against
// the real database are the contract suite's (test/e2e/platform/setting-overrides.contract.e2e.spec.ts).

import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { SettingScope } from '../../../src/platform/core/domain/settings/setting.js';
import { PrismaSettingOverrides } from '../../../src/platform/infrastructure/data/prisma/PrismaSettingOverrides.js';
import { transactionalEventLog } from '../../_helpers/transactional-event-log.js';

interface Row {
  id: string;
  key: string;
  scopeLevel: string;
  scopeId: string | null;
  value: unknown;
  changedBy: string;
  changedAt: Date;
}

const GLOBAL: SettingScope = { level: 'global', id: null };
const KEY = 'planning.step.maxDoesEntries';

// One table, shared by every adapter made over it: two adapters are two processes.
function database() {
  const table: Row[] = [];
  let ids = 0;
  const findMany = vi.fn(() => Promise.resolve(table.map((row) => ({ ...row }))));
  const tx = {
    ...transactionalEventLog(),
    settingOverride: {
      findFirst: ({ where }: { where: Pick<Row, 'key' | 'scopeLevel' | 'scopeId'> }) =>
        Promise.resolve(
          table.find(
            (row) =>
              row.key === where.key &&
              row.scopeLevel === where.scopeLevel &&
              row.scopeId === where.scopeId,
          ) ?? null,
        ),
      create: ({ data }: { data: Omit<Row, 'id'> }) => {
        ids += 1;
        table.push({ ...data, id: String(ids) });
        return Promise.resolve({});
      },
      update: ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = table.find((r) => r.id === where.id);
        if (row !== undefined) Object.assign(row, data);
        return Promise.resolve({});
      },
      delete: ({ where }: { where: { id: string } }) => {
        table.splice(
          table.findIndex((r) => r.id === where.id),
          1,
        );
        return Promise.resolve({});
      },
    },
  };
  const prisma = {
    settingOverride: { findMany },
    $transaction: (run: (t: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as PrismaClient;
  let at = 0;
  const spawn = () => new PrismaSettingOverrides(prisma, { now: () => at });
  return { spawn, findMany, advance: (ms: number) => (at += ms) };
}

const valueIn = async (store: PrismaSettingOverrides) =>
  (await store.list()).find((row) => row.key === KEY)?.value;

describe('PrismaSettingOverrides, cached per process', () => {
  it('reads the table once per 30 s, and again after its own write', async () => {
    const { spawn, findMany, advance } = database();
    const store = spawn();
    await store.list();
    advance(29_999);
    await store.list();
    expect(findMany).toHaveBeenCalledTimes(1);
    advance(1);
    await store.list();
    expect(findMany).toHaveBeenCalledTimes(2);

    await store.set(KEY, GLOBAL, 12, 'auth0|ada');
    expect(await valueIn(store)).toBe(12);
    expect(findMany).toHaveBeenCalledTimes(3);

    await store.reset(KEY, GLOBAL, 'auth0|ada');
    expect(await valueIn(store)).toBeUndefined();
    expect(findMany).toHaveBeenCalledTimes(4);
  });

  it('keeps its cache when a write changes nothing', async () => {
    const { spawn, findMany } = database();
    const store = spawn();
    await store.set(KEY, GLOBAL, 12, 'auth0|ada');
    await store.list();
    expect(await store.set(KEY, GLOBAL, 12, 'auth0|ada')).toBeNull();
    expect(await store.reset(KEY, { level: 'customer', id: 'c' }, 'auth0|ada')).toBeNull();
    await store.list();
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it("sees another process's set and reset only when its own TTL runs out", async () => {
    const { spawn, advance } = database();
    const api = spawn();
    const worker = spawn();
    expect(await valueIn(worker)).toBeUndefined();

    await api.set(KEY, GLOBAL, 12, 'auth0|ada');
    expect(await valueIn(api)).toBe(12);
    advance(29_999);
    expect(await valueIn(worker)).toBeUndefined();
    advance(1);
    expect(await valueIn(worker)).toBe(12);

    await api.reset(KEY, GLOBAL, 'auth0|ada');
    expect(await valueIn(api)).toBeUndefined();
    advance(29_999);
    expect(await valueIn(worker)).toBe(12);
    advance(1);
    expect(await valueIn(worker)).toBeUndefined();
  });
});
