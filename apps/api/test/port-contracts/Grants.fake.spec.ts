import { AsyncLocalStorage } from 'node:async_hooks';
import { expect, it, vi } from 'vitest';
import { StoredGrants } from '../../src/organization/core/grants/StoredGrants.js';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import {
  readGrants,
  registerGrants,
  resetGrants,
  withGrantView,
} from '../../src/organization/core/ports/Grants.port.js';
import { currentPlaces, customerVisible } from '../../src/shared/core/domain/access-scope.js';
import { describeGrants } from './Grants.contract.js';

describeGrants('FakeGrants', () => {
  const grants = new FakeGrants();
  return {
    grants,
    give: (role, place) => {
      grants.grant('known', role, place);
    },
    revoke: () => {
      grants.revokeAll('known');
    },
    fail: () => {
      grants.failWith();
    },
  };
});

describeGrants('StoredGrants', async () => {
  const store = new FakePeopleStore();
  const { id } = await store.create({
    name: 'Known',
    identities: [{ provider: 'auth0', subject: 'known' }],
  });
  return {
    grants: new StoredGrants(store),
    give: async (role, place) => {
      await store.give(id, role, place);
    },
    revoke: async () => {
      for (const g of await store.grantsFor(id)) await store.remove(g.id);
    },
    fail: () => {
      vi.spyOn(store, 'grantsFor').mockRejectedValue(new Error('offline'));
    },
  };
});

it('reuses a read for the same person and operation only', async () => {
  const grants = new FakeGrants().grant('one', 'engineer', 'b');
  registerGrants(grants);
  try {
    const view = await readGrants('one');
    await withGrantView('one', view, async () => {
      expect(await readGrants('one')).toBe(view);
      expect((await readGrants('two')).placesWith('work.view')).toEqual([]);
    });
    grants.revokeAll('one');
    expect((await readGrants('one')).placesWith('work.view')).toEqual([]);
    expect(grants.asked).toHaveLength(3);
  } finally {
    resetGrants();
  }
});

it('expires the query scope when a request finishes even for detached work', async () => {
  const view = await new FakeGrants().grant('one', 'viewer', 'b').read('one');
  const after = await withGrantView('one', view, async () => {
    expect(await customerVisible('b')).toBe(true);
    expect(await customerVisible('c')).toBe(false);
    return AsyncLocalStorage.bind(async () => [currentPlaces(), await customerVisible('b')]);
  });
  expect(await after()).toEqual([[], false]);
});
