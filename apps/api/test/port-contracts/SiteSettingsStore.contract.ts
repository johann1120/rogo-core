import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SiteSettingsStore } from '../../src/platform/core/ports/SiteSettingsStore.port.js';

interface Fixture {
  store: SiteSettingsStore;
  people: [string, string];
  teardown?: () => Promise<void>;
}

export function describeSiteSettingsStore(name: string, setup: () => Fixture | Promise<Fixture>) {
  describe(`SiteSettingsStore — ${name}`, () => {
    let fixture: Fixture;
    beforeAll(async () => {
      fixture = await setup();
    });
    afterAll(async () => {
      await fixture.teardown?.();
    });

    it('reads nothing where nothing was put', async () => {
      const [personId] = fixture.people;
      expect(await fixture.store.get({ personId, scope: 'product:a', key: 'none' })).toBeNull();
    });

    it('keeps a value per person, scope and key, and replaces it on the next put', async () => {
      const [ada, grace] = fixture.people;
      const at = { personId: ada, scope: 'product:a', key: 'work-list' };
      await fixture.store.put(at, { owner: 'mine', areaIds: ['x'] });
      await fixture.store.put({ ...at, scope: 'product:b' }, { owner: 'everyone' });
      await fixture.store.put({ ...at, key: 'last-place' }, { productId: 'a' });
      await fixture.store.put({ ...at, personId: grace }, { owner: 'grace' });
      expect(await fixture.store.get(at)).toEqual({ owner: 'mine', areaIds: ['x'] });
      expect(await fixture.store.get({ ...at, scope: 'product:b' })).toEqual({ owner: 'everyone' });
      expect(await fixture.store.get({ ...at, key: 'last-place' })).toEqual({ productId: 'a' });
      expect(await fixture.store.get({ ...at, personId: grace })).toEqual({ owner: 'grace' });
      await fixture.store.put(at, { owner: 'everyone', areaIds: [] });
      expect(await fixture.store.get(at)).toEqual({ owner: 'everyone', areaIds: [] });
    });

    it('hands out a copy, not the stored value', async () => {
      const [personId] = fixture.people;
      const at = { personId, scope: 'product:c', key: 'work-list' };
      const value = { areaIds: ['x'] };
      await fixture.store.put(at, value);
      value.areaIds.push('y');
      const read = await fixture.store.get(at);
      expect(read).toEqual({ areaIds: ['x'] });
    });
  });
}
