import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FeatureLinkWrite } from '../../src/product/core/ports/FeatureLinkStore.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import type { ProductStoresFactory, ProductStoresHarness } from './product-stores.harness.js';

export function describeFeatureLinkStoreContract(
  name: string,
  factory: ProductStoresFactory,
): void {
  describe(`IFeatureLinkStore — ${name}`, () => {
    let h: ProductStoresHarness;
    beforeEach(async () => {
      h = await factory();
    });
    afterEach(async () => {
      await h.teardown?.();
    });
    const feature = () =>
      h.features.create({
        customerId: h.customerId,
        opId: randomUUID(),
        by: 'person:a',
        projectId: randomUUID(),
        productId: randomUUID(),
        title: 'Feature',
      });
    const input = (featureId: string | null): FeatureLinkWrite => ({
      customerId: h.customerId,
      opId: randomUUID(),
      by: 'person:a',
      workItemId: randomUUID(),
      featureId,
      baseVersion: 0,
    });
    it('links once on concurrent retry, detects mismatch before stale and scopes reads', async () => {
      const f = await feature();
      const write = input(f.id);
      const [a, b] = await Promise.all([h.links.set(write), h.links.set(write)]);
      expect(a).toEqual(b);
      expect(a).toMatchObject({
        featureId: f.id,
        workItemId: write.workItemId,
        version: 1,
        by: write.by,
      });
      expect(await h.links.ofFeature(h.customerId, f.id)).toEqual([a]);
      expect(await h.links.all(h.customerId)).toEqual([a]);
      expect(await h.links.get(h.otherCustomerId, write.workItemId)).toBeNull();
      expect(await h.links.ofFeature(h.otherCustomerId, f.id)).toEqual([]);
      await expect(h.links.set({ ...write, featureId: null })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(h.links.set({ ...write, opId: randomUUID() })).rejects.toMatchObject({
        code: 'STALE',
      });
      await expect(
        h.links.set({
          ...write,
          customerId: h.otherCustomerId,
          opId: randomUUID(),
          featureId: null,
          baseVersion: 1,
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      a.featureId = null;
      expect((await h.links.get(h.customerId, write.workItemId))?.featureId).toBe(f.id);
    });
    it('moves and unlinks through a retained tombstone so versions never reset; old receipts still replay', async () => {
      const [a, b] = await Promise.all([feature(), feature()]);
      const write = input(a.id);
      const first = await h.links.set(write);
      const moved = await h.links.set({
        ...write,
        opId: randomUUID(),
        featureId: b.id,
        baseVersion: 1,
      });
      expect(moved.version).toBe(2);
      expect(await h.links.ofFeature(h.customerId, a.id)).toEqual([]);
      const unlinked = await h.links.set({
        ...write,
        opId: randomUUID(),
        featureId: null,
        baseVersion: 2,
      });
      expect(unlinked.version).toBe(3);
      expect(await h.links.get(h.customerId, write.workItemId)).toEqual(unlinked);
      expect(await h.links.all(h.customerId)).toEqual([]);
      await expect(h.links.set({ ...write, opId: randomUUID() })).rejects.toMatchObject({
        code: 'STALE',
      });
      const relinked = await h.links.set({ ...write, opId: randomUUID(), baseVersion: 3 });
      expect(relinked.version).toBe(4);
      expect(await h.links.set(write)).toEqual(first);
      expect((await h.links.get(h.customerId, write.workItemId))?.version).toBe(4);
    });
    it('refuses an unknown or another customer’s feature without leaving a link', async () => {
      const f = await feature();
      const write = input(randomUUID());
      await expect(h.links.set(write)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        h.links.set({ ...write, customerId: h.otherCustomerId, featureId: f.id }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await h.links.get(h.customerId, write.workItemId)).toBeNull();
    });
    it('repairs a deleted work-item link without blocking feature deletion, keeps its tombstone and is repeatable', async () => {
      const f = await feature();
      const write = input(f.id);
      await h.links.set(write);
      await h.links.dropMissing(h.otherCustomerId, write.workItemId);
      expect(await h.links.ofFeature(h.customerId, f.id)).toHaveLength(1);
      await h.links.dropMissing(h.customerId, write.workItemId);
      await h.links.dropMissing(h.customerId, write.workItemId);
      expect(await h.links.get(h.customerId, write.workItemId)).toMatchObject({
        featureId: null,
        version: 2,
      });
      await h.features.deleteFeature({
        customerId: h.customerId,
        opId: randomUUID(),
        by: 'person:a',
        id: f.id,
        baseVersion: 1,
      });
      expect(await h.features.get(h.customerId, f.id)).toBeNull();
    });
    it('rolls a link and its receipt back on failure, then retries cleanly', async () => {
      const f = await feature();
      const write = input(f.id);
      h.failNextCommit();
      await expect(h.links.set(write)).rejects.toThrow('injected rollback');
      expect(await h.links.get(h.customerId, write.workItemId)).toBeNull();
      expect((await h.links.set(write)).version).toBe(1);
    });
  });
}

// The same owner also persists the target product context and atomic direct-area set.
export function describeProductAreaLinkStoreContract(
  name: string,
  factory: ProductStoresFactory,
): void {
  describe(`IFeatureLinkStore product areas — ${name}`, () => {
    let h: ProductStoresHarness;
    beforeEach(async () => {
      h = await factory();
    });
    afterEach(async () => {
      await h.teardown?.();
    });
    const setup = async () => {
      const productId = randomUUID();
      const create = {
        customerId: h.customerId,
        productId,
        title: 'Area',
        opId: randomUUID(),
        by: 'person:a',
      };
      const a = await h.areas.create(create);
      const b = await h.areas.create({ ...create, title: 'Other', opId: randomUUID() });
      return {
        a,
        b,
        write: {
          customerId: h.customerId,
          productId,
          projectId: randomUUID(),
          workItemId: randomUUID(),
          areaIds: [b.id, a.id, a.id],
          baseVersion: 0,
          by: 'person:a',
          opId: randomUUID(),
          context: { title: 'Preserved creation payload' },
        },
      };
    };
    it('atomically normalizes a set, replays concurrent/reordered retries before stale checks and binds payload', async () => {
      const { a, b, write } = await setup();
      const [first, replay] = await Promise.all([
        h.links.replaceAreas(write),
        h.links.replaceAreas({ ...write, areaIds: [a.id, b.id] }),
      ]);
      expect(first).toEqual(replay);
      expect(first).toMatchObject({
        productId: write.productId,
        projectId: write.projectId,
        version: 1,
      });
      expect(first.areaIds).toEqual([a.id, b.id].toSorted((a, b) => a.localeCompare(b)));
      expect(await h.links.ofProduct(h.customerId, write.productId, EVERYONE)).toEqual([first]);
      first.areaIds.length = 0;
      expect((await h.links.getAreas(h.customerId, write.workItemId))?.areaIds).toHaveLength(2);
      await expect(h.links.replaceAreas({ ...write, areaIds: [a.id] })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(
        h.links.replaceAreas({ ...write, context: { changed: true } }),
      ).rejects.toMatchObject({ code: 'OP_MISMATCH' });
      await expect(h.links.replaceAreas({ ...write, opId: randomUUID() })).rejects.toMatchObject({
        code: 'STALE',
      });
    });
    it('retains product context and a monotonic version after removing the last link and relinking', async () => {
      const { a, write } = await setup();
      const first = await h.links.replaceAreas(write);
      const empty = await h.links.replaceAreas({
        ...write,
        opId: randomUUID(),
        baseVersion: 1,
        areaIds: [],
      });
      expect(empty).toMatchObject({
        productId: write.productId,
        projectId: write.projectId,
        areaIds: [],
        version: 2,
      });
      expect(await h.links.ofProduct(h.customerId, write.productId, EVERYONE)).toEqual([empty]);
      const third = await h.links.replaceAreas({
        ...write,
        opId: randomUUID(),
        baseVersion: 2,
        areaIds: [a.id],
      });
      expect(third).toMatchObject({ areaIds: [a.id], version: 3 });
      expect(await h.links.replaceAreas(write)).toEqual(first);
      expect((await h.links.getAreas(h.customerId, write.workItemId))?.version).toBe(3);
    });
    it('creates Uncategorized work with a retained context before any area is selected', async () => {
      const { write } = await setup();
      const empty = await h.links.replaceAreas({ ...write, areaIds: [] });
      expect(empty).toMatchObject({
        productId: write.productId,
        projectId: write.projectId,
        areaIds: [],
        version: 1,
      });
      expect(await h.links.getAreas(h.customerId, write.workItemId)).toEqual(empty);
      expect(await h.links.ofProduct(h.customerId, write.productId, EVERYONE)).toEqual([empty]);
    });
    it('isolates customers/products and refuses changing an established execution context', async () => {
      const { a, write } = await setup();
      await h.links.replaceAreas(write);
      expect(await h.links.getAreas(h.otherCustomerId, write.workItemId)).toBeNull();
      expect(await h.links.ofProduct(h.otherCustomerId, write.productId, EVERYONE)).toEqual([]);
      expect(await h.links.ofProduct(h.customerId, randomUUID(), EVERYONE)).toEqual([]);
      for (const changes of [
        { customerId: h.otherCustomerId },
        { productId: randomUUID() },
        { projectId: randomUUID() },
      ])
        await expect(
          h.links.replaceAreas({
            ...write,
            ...changes,
            opId: randomUUID(),
            baseVersion: 1,
            areaIds: [],
          }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        h.links.replaceAreas({
          ...write,
          workItemId: randomUUID(),
          productId: randomUUID(),
          areaIds: [a.id],
          opId: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        h.links.replaceAreas({
          ...write,
          workItemId: randomUUID(),
          customerId: h.otherCustomerId,
          opId: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        h.links.replaceAreas({
          ...write,
          workItemId: randomUUID(),
          areaIds: [randomUUID()],
          opId: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
    it('serializes concurrent edits so only one command based on the same version wins', async () => {
      const { a, b, write } = await setup();
      await h.links.replaceAreas(write);
      const results = await Promise.allSettled([
        h.links.replaceAreas({ ...write, opId: randomUUID(), baseVersion: 1, areaIds: [a.id] }),
        h.links.replaceAreas({ ...write, opId: randomUUID(), baseVersion: 1, areaIds: [b.id] }),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((result) => result.status === 'rejected')).toMatchObject({
        reason: { code: 'STALE' },
      });
      expect((await h.links.getAreas(h.customerId, write.workItemId))?.version).toBe(2);
    });
    it('rolls the whole set and receipt back after a failed replacement', async () => {
      const { a, write } = await setup();
      const first = await h.links.replaceAreas(write);
      const edit = { ...write, opId: randomUUID(), baseVersion: 1, areaIds: [a.id] };
      h.failNextCommit();
      await expect(h.links.replaceAreas(edit)).rejects.toThrow('injected rollback');
      expect(await h.links.getAreas(h.customerId, write.workItemId)).toEqual(first);
      expect(await h.links.replaceAreas(edit)).toMatchObject({ areaIds: [a.id], version: 2 });
    });
    it('repairs all associations safely, preserves context/version and permits area deletion', async () => {
      const { a, b, write } = await setup();
      const first = await h.links.replaceAreas(write);
      await h.links.dropMissingAreas(h.otherCustomerId, write.workItemId);
      expect(await h.links.getAreas(h.customerId, write.workItemId)).toEqual(first);
      await h.links.dropMissingAreas(h.customerId, write.workItemId);
      await h.links.dropMissingAreas(h.customerId, write.workItemId);
      expect(await h.links.getAreas(h.customerId, write.workItemId)).toMatchObject({
        productId: write.productId,
        projectId: write.projectId,
        version: 2,
        areaIds: [],
      });
      for (const area of [a, b])
        await h.areas.delete({
          customerId: h.customerId,
          id: area.id,
          baseVersion: area.version,
          opId: randomUUID(),
          by: write.by,
        });
      // Receipt replay is still valid after the original target areas no longer exist.
      expect(await h.links.replaceAreas(write)).toEqual(first);
      expect((await h.links.getAreas(h.customerId, write.workItemId))?.areaIds).toEqual([]);
    });
  });
}
