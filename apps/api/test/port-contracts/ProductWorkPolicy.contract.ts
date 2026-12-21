import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  manualPolicy,
  type ProductWorkPolicy,
  type WorkPolicyChange,
} from '../../src/product/core/ports/ProductWorkPolicy.port.js';

const at = new Date('2026-12-21T10:00:00Z');
const later = new Date('2026-12-21T11:00:00Z');

function change(
  customerId: string,
  productId: string,
  overrides: Partial<WorkPolicyChange> = {},
): WorkPolicyChange {
  return {
    customerId,
    productId,
    version: 0,
    accept: 'manual',
    start: 'manual',
    release: 'manual',
    by: 'person-a',
    at,
    ...overrides,
  };
}

export function describeProductWorkPolicy(name: string, build: () => ProductWorkPolicy) {
  describe(`ProductWorkPolicy — ${name}`, () => {
    it('answers every mode manual, version 0 and no setter for a product never set', async () => {
      const store = build();
      const customerId = randomUUID();
      const productId = randomUUID();
      expect(await store.of(customerId, productId)).toEqual(manualPolicy(customerId, productId));
      expect(await store.withAuto('start')).toEqual([]);
    });

    it('writes on the current version, names the setter and the time of each changed mode only', async () => {
      const store = build();
      const customerId = randomUUID();
      const productId = randomUUID();
      const first = await store.set(change(customerId, productId, { start: 'auto' }));
      expect(first).toEqual({
        outcome: 'written',
        policy: {
          customerId,
          productId,
          accept: 'manual',
          start: 'auto',
          release: 'manual',
          acceptSetBy: null,
          startSetBy: 'person-a',
          releaseSetBy: null,
          acceptSetAt: null,
          startSetAt: at,
          releaseSetAt: null,
          version: 1,
          updatedAt: at,
        },
      });
      const second = await store.set(
        change(customerId, productId, {
          version: 1,
          start: 'auto',
          release: 'auto',
          by: 'person-b',
          at: later,
        }),
      );
      expect(second.outcome).toBe('written');
      expect(second.policy).toMatchObject({
        start: 'auto',
        startSetBy: 'person-a',
        startSetAt: at,
        release: 'auto',
        releaseSetBy: 'person-b',
        releaseSetAt: later,
        version: 2,
        updatedAt: later,
      });
      expect(await store.of(customerId, productId)).toEqual(second.policy);
    });

    it('refuses a stale version and leaves the policy as it was', async () => {
      const store = build();
      const customerId = randomUUID();
      const productId = randomUUID();
      await store.set(change(customerId, productId, { accept: 'auto' }));
      const stale = await store.set(change(customerId, productId, { release: 'auto' }));
      expect(stale.outcome).toBe('stale');
      expect(stale.policy).toMatchObject({ accept: 'auto', release: 'manual', version: 1 });
      expect(await store.of(customerId, productId)).toMatchObject({ release: 'manual' });
    });

    it('lists the products with a mode on auto, across customers', async () => {
      const store = build();
      const a = { customerId: randomUUID(), productId: randomUUID() };
      const b = { customerId: randomUUID(), productId: randomUUID() };
      await store.set(change(a.customerId, a.productId, { release: 'auto' }));
      await store.set(change(b.customerId, b.productId, { accept: 'auto' }));
      const releasing = await store.withAuto('release');
      expect(releasing.map((p) => p.productId)).toEqual([a.productId]);
      const accepting = await store.withAuto('accept');
      expect(accepting.map((p) => [p.customerId, p.acceptSetBy])).toEqual([
        [b.customerId, 'person-a'],
      ]);
    });
  });
}
