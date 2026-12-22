import { expect, it, vi } from 'vitest';
import { StoredGrants } from '../../src/organization/core/grants/StoredGrants.js';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { Viewer } from '../../src/shared/core/domain/access-scope.js';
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

it('reads the store on every read: a revoked grant is gone on the next one', async () => {
  const grants = new FakeGrants().grant('one', 'engineer', 'b');
  const before = await grants.read('one');
  grants.revokeAll('one');
  const after = await grants.read('one');
  expect(before.placesWith('work.view')).not.toEqual([]);
  expect(after.placesWith('work.view')).toEqual([]);
  expect(grants.asked).toHaveLength(2);
});

it('a viewer answers the same in work that outlives the call that built it', async () => {
  const view = await new FakeGrants().grant('one', 'viewer', 'b').read('one');
  const viewer = Viewer.person('one', view);
  const later = await new Promise<unknown>((resolve, reject) => {
    setImmediate(() => {
      Promise.all([
        viewer.can('work.view', { customerId: 'b' }),
        viewer.can('work.view', { customerId: 'c' }),
      ]).then(([own, other]) => {
        resolve([viewer.restrictedTo(), own, other]);
      }, reject);
    });
  });
  expect(later).toEqual([view.placesWith('work.view'), true, false]);
});
