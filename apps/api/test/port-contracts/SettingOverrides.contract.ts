// The ISettingOverrides port CONTRACT (_plans/settings-registry/settings-registry.md, 2.3): nothing
// stored lists nothing; an override is stored at global, a customer or a repository, one per
// (key, scope) — global included — and a second set replaces it; setting the stored value again
// writes nothing; a reset removes it and says what it was, a reset of nothing is null; every set
// and reset is history with before and after, newest first, filtered by key, limited; `false` and
// `0` are values, not "none"; a set or reset whose history cannot be written changes nothing. Run
// against the fake in `pnpm check` (SettingOverrides.fake.spec.ts) and against Prisma on the e2e
// database (test/e2e/platform/setting-overrides.contract.e2e.spec.ts).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  SettingOverride,
  SettingScope,
} from '../../src/platform/core/domain/settings/setting.js';
import type { ISettingOverrides } from '../../src/platform/core/ports/SettingOverrides.port.js';

export interface SettingOverridesContractHarness {
  store: ISettingOverrides;
  // Another process over the same storage: a cache of its own, empty when made, so it reads what
  // is stored now.
  fresh(): ISettingOverrides;
  // Runs `body` with a store over the same storage whose history write fails.
  withFailingHistory<T>(body: (store: ISettingOverrides) => Promise<T>): Promise<T>;
  // A key of this run's own: the table is global, so a run never shares a key with another.
  key(name: string): string;
  // Scope ids; the store does not check that they exist (the settings service does).
  customerId: string;
  repositoryId: string;
  teardown?(): Promise<void>;
}

const GLOBAL: SettingScope = { level: 'global', id: null };

function pause(ms = 5): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function describeSettingOverridesContract(
  name: string,
  makeHarness: () => Promise<SettingOverridesContractHarness>,
): void {
  describe(`ISettingOverrides contract — ${name}`, () => {
    let h: SettingOverridesContractHarness;
    let customer: SettingScope;
    let repository: SettingScope;
    const keys = new Set<string>();

    const key = (n: string): string => {
      const made = h.key(n);
      keys.add(made);
      return made;
    };
    const own = (rows: readonly SettingOverride[]) => rows.filter((row) => keys.has(row.key));
    const rowsOf = async (k: string, store = h.fresh()) =>
      (await store.list()).filter((row) => row.key === k);

    beforeAll(async () => {
      h = await makeHarness();
      customer = { level: 'customer', id: h.customerId };
      repository = { level: 'repository', id: h.repositoryId };
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('lists nothing before anything is stored', async () => {
      key('empty');
      expect(own(await h.store.list())).toEqual([]);
      expect(await h.store.history([...keys], 10)).toEqual([]);
    });

    it('stores an override at global, a customer and a repository, and lists each', async () => {
      const k = key('three-scopes');
      const atGlobal = await h.store.set(k, GLOBAL, 10, 'auth0|ada');
      expect(atGlobal).toMatchObject({ key: k, scope: GLOBAL, before: null, after: 10 });
      expect(atGlobal?.changedBy).toBe('auth0|ada');
      expect(atGlobal?.changedAt).toBeInstanceOf(Date);
      await h.store.set(k, customer, 20, 'auth0|bob');
      await h.store.set(k, repository, 30, 'auth0|cy');

      const listed = await h.store.list();
      const mine = listed.filter((row) => row.key === k);
      expect(
        mine
          .map((row) => [row.scope.level, row.scope.id, row.value, row.changedBy])
          .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
      ).toEqual([
        ['customer', h.customerId, 20, 'auth0|bob'],
        ['global', null, 10, 'auth0|ada'],
        ['repository', h.repositoryId, 30, 'auth0|cy'],
      ]);
      for (const row of mine) expect(row.changedAt).toBeInstanceOf(Date);
    });

    it('keeps one row per key and scope: a second set replaces the first', async () => {
      const k = key('replace');
      await h.store.set(k, customer, 'first', 'auth0|ada');
      const second = await h.store.set(k, customer, 'second', 'auth0|bob');
      expect(second).toMatchObject({ before: 'first', after: 'second', changedBy: 'auth0|bob' });
      const rows = await rowsOf(k, h.store);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ scope: customer, value: 'second', changedBy: 'auth0|bob' });
    });

    it('keeps one global row per key', async () => {
      const k = key('global-once');
      await h.store.set(k, GLOBAL, 1, 'auth0|ada');
      await h.store.set(k, GLOBAL, 2, 'auth0|ada');
      const rows = await rowsOf(k);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ scope: GLOBAL, value: 2 });
    });

    it('writes nothing, and no history, when the stored value is set again', async () => {
      const k = key('equal');
      await h.store.set(k, repository, { limits: [1, 2], mode: 'strict' }, 'auth0|ada');
      // The same JSON, its keys in another order.
      expect(
        await h.store.set(k, repository, { mode: 'strict', limits: [1, 2] }, 'auth0|bob'),
      ).toBeNull();
      expect(await h.store.history([k], 10)).toHaveLength(1);
      expect((await rowsOf(k))[0]?.changedBy).toBe('auth0|ada');
      // An order that differs inside a list is a different value.
      expect(
        await h.store.set(k, repository, { limits: [2, 1], mode: 'strict' }, 'auth0|bob'),
      ).not.toBeNull();
    });

    it('resets an override: removes it and records what it was', async () => {
      const k = key('reset');
      await h.store.set(k, GLOBAL, 5, 'auth0|ada');
      await h.store.set(k, customer, 7, 'auth0|ada');
      await pause();
      const reset = await h.store.reset(k, customer, 'auth0|bob');
      expect(reset).toMatchObject({
        key: k,
        scope: customer,
        before: 7,
        after: null,
        changedBy: 'auth0|bob',
      });
      const rows = await rowsOf(k, h.store);
      expect(rows.map((row) => [row.scope.level, row.value])).toEqual([['global', 5]]);
      const [latest] = await h.store.history([k], 1);
      expect(latest).toMatchObject({
        scope: customer,
        before: 7,
        after: null,
        changedBy: 'auth0|bob',
      });
    });

    it('answers null for a reset of nothing, and writes no history', async () => {
      const k = key('reset-nothing');
      expect(await h.store.reset(k, GLOBAL, 'auth0|ada')).toBeNull();
      await h.store.set(k, customer, 1, 'auth0|ada');
      expect(await h.store.reset(k, repository, 'auth0|ada')).toBeNull();
      expect(await h.store.history([k], 10)).toHaveLength(1);
    });

    it('answers history newest first, for the keys asked, up to the limit', async () => {
      const a = key('history-a');
      const b = key('history-b');
      const other = key('history-other');
      await h.store.set(a, GLOBAL, 1, 'auth0|ada');
      await pause();
      await h.store.set(other, GLOBAL, 1, 'auth0|ada');
      await pause();
      await h.store.set(b, customer, 2, 'auth0|bob');
      await pause();
      await h.store.set(a, GLOBAL, 3, 'auth0|cy');
      await pause();
      await h.store.reset(b, customer, 'auth0|dee');

      const all = await h.store.history([a, b], 10);
      expect(all.map((c) => [c.key, c.scope.level, c.before, c.after, c.changedBy])).toEqual([
        [b, 'customer', 2, null, 'auth0|dee'],
        [a, 'global', 1, 3, 'auth0|cy'],
        [b, 'customer', null, 2, 'auth0|bob'],
        [a, 'global', null, 1, 'auth0|ada'],
      ]);
      for (const change of all) expect(change.changedAt).toBeInstanceOf(Date);
      expect((await h.store.history([a, b], 2)).map((c) => c.changedBy)).toEqual([
        'auth0|dee',
        'auth0|cy',
      ]);
      expect((await h.store.history([other], 10)).map((c) => c.key)).toEqual([other]);
      expect(await h.store.history([], 10)).toEqual([]);
    });

    it('stores false and 0 as values, not as nothing', async () => {
      const off = key('false');
      const zero = key('zero');
      expect(await h.store.set(off, GLOBAL, false, 'auth0|ada')).toMatchObject({
        before: null,
        after: false,
      });
      expect(await h.store.set(zero, repository, 0, 'auth0|ada')).toMatchObject({
        before: null,
        after: 0,
      });
      expect((await rowsOf(off))[0]?.value).toBe(false);
      expect((await rowsOf(zero))[0]?.value).toBe(0);
      expect(await h.store.set(off, GLOBAL, false, 'auth0|ada')).toBeNull();
      expect(await h.store.set(off, GLOBAL, true, 'auth0|ada')).toMatchObject({
        before: false,
        after: true,
      });
      expect(await h.store.reset(zero, repository, 'auth0|ada')).toMatchObject({
        before: 0,
        after: null,
      });
      expect((await h.store.history([off], 10)).map((c) => [c.before, c.after])).toEqual([
        [false, true],
        [null, false],
      ]);
    });

    it('commits a set or reset with its history, or not at all', async () => {
      const fresh = key('atomic-new');
      const existing = key('atomic-existing');
      await h.store.set(existing, customer, 'kept', 'auth0|ada');

      await h.withFailingHistory(async (broken) => {
        await expect(broken.set(fresh, GLOBAL, 1, 'auth0|bob')).rejects.toThrow();
        await expect(broken.set(existing, customer, 'lost', 'auth0|bob')).rejects.toThrow();
        await expect(broken.reset(existing, customer, 'auth0|bob')).rejects.toThrow();
      });

      expect(await rowsOf(fresh)).toEqual([]);
      const rows = await rowsOf(existing);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ value: 'kept', changedBy: 'auth0|ada' });
      expect(await h.store.history([fresh, existing], 10)).toHaveLength(1);
    });
  });
}
