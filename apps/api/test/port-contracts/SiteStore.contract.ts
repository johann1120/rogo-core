import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SiteInput, SiteStore } from '../../src/organization/core/ports/SiteStore.port.js';

interface Fixture {
  store: SiteStore;
  customers: [string, string, string];
  teardown?(): Promise<void>;
}

const fingerprint = () => (randomUUID() + randomUUID()).replaceAll('-', '');

const site = (customerId: string, extra: Partial<SiteInput> = {}): SiteInput => ({
  customerId,
  name: 'Site',
  link: 'https://site.example.com',
  accessTeam: 'team',
  accessAudience: randomUUID(),
  certificate: fingerprint(),
  ...extra,
});
export function describeSiteStore(name: string, setup: () => Fixture | Promise<Fixture>) {
  describe(`SiteStore — ${name}`, () => {
    let fixture: Fixture;
    let store: SiteStore;

    beforeAll(async () => {
      fixture = await setup();
      store = fixture.store;
    });
    afterAll(async () => {
      await fixture.teardown?.();
    });

    it('adds a site, finds it by id and certificate, and detaches what it returns', async () => {
      const [customerId] = fixture.customers;
      const input = site(customerId, { name: ' First ', accessTeam: ' Team-One ' });
      const added = await store.add({
        ...input,
        certificate: input.certificate.toUpperCase().replaceAll(/(..)(?=.)/g, '$1:'),
      });
      expect(added).toEqual({
        ...input,
        id: added.id,
        name: 'First',
        accessTeam: 'team-one',
      });
      const copy = { ...added };
      added.name = 'changed';
      expect(await store.byId(copy.id)).toEqual(copy);
      expect(await store.byCertificate(copy.certificate)).toEqual(copy);
      expect(await store.byId(randomUUID())).toBeNull();
      expect(await store.byCertificate(fingerprint())).toBeNull();
    });

    it('keeps one site per customer, certificate and audience, even on a race', async () => {
      const [, customerId, other] = fixture.customers;
      const input = site(customerId);
      const results = await Promise.allSettled([store.add(input), store.add(input)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((r) => r.status === 'rejected')).toMatchObject({
        reason: { code: 'DUPLICATE_SITE' },
      });
      for (const taken of [
        site(customerId),
        site(other, { certificate: input.certificate }),
        site(other, { accessAudience: input.accessAudience }),
      ]) {
        await expect(store.add(taken)).rejects.toMatchObject({ code: 'DUPLICATE_SITE' });
      }
      const held = await store.byCertificate(input.certificate);
      if (!held) throw new Error('Missing site');
      expect(await store.remove(held.id)).toEqual(held);
      expect(await store.remove(held.id)).toBeNull();
      expect(await store.byId(held.id)).toBeNull();
      expect(await store.byCertificate(input.certificate)).toBeNull();
      const again = await store.add(input);
      expect(again.id).not.toBe(held.id);
      expect(await store.remove(again.id)).toEqual(again);
    });

    it('lists the sites of the named customers only, by name', async () => {
      const [first, second, third] = fixture.customers;
      for (const id of fixture.customers) {
        for (const held of await store.ofCustomers([id])) await store.remove(held.id);
      }
      const b = await store.add(site(first, { name: 'Beta' }));
      const a = await store.add(site(second, { name: 'Alpha' }));
      await store.add(site(third, { name: 'Gamma' }));
      expect(await store.ofCustomers([first, second])).toEqual([a, b]);
      expect(await store.ofCustomers([])).toEqual([]);
      expect(await store.ofCustomers([randomUUID()])).toEqual([]);
    });

    it('refuses a malformed site and an unknown customer without a partial write', async () => {
      const [customerId] = fixture.customers;
      for (const held of await store.ofCustomers([customerId])) await store.remove(held.id);
      for (const bad of [
        { name: ' ' },
        { link: 'http://site.example.com' },
        { link: 'not a link' },
        { accessTeam: 'team.cloudflareaccess.com' },
        { accessAudience: ' ' },
        { certificate: 'abc' },
      ]) {
        await expect(store.add(site(customerId, bad))).rejects.toMatchObject({
          code: 'INVALID_SITE',
        });
      }
      await expect(store.add(site(randomUUID()))).rejects.toMatchObject({
        code: 'UNKNOWN_CUSTOMER',
      });
      expect(await store.ofCustomers([customerId])).toEqual([]);
    });
  });
}
