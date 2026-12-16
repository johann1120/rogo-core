import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FeatureCreate } from '../../src/product/core/ports/FeatureStore.port.js';
import type { ProductStoresFactory, ProductStoresHarness } from './product-stores.harness.js';

export function describeFeatureStoreContract(name: string, factory: ProductStoresFactory): void {
  describe(`IFeatureStore — ${name}`, () => {
    let h: ProductStoresHarness;
    beforeEach(async () => {
      h = await factory();
    });
    afterEach(async () => {
      await h.teardown?.();
    });
    const input = (): FeatureCreate => ({
      customerId: h.customerId,
      by: 'person:a',
      opId: randomUUID(),
      productId: randomUUID(),
      projectId: randomUUID(),
      title: 'A feature',
    });
    it('replays concurrent create, rejects payload reuse and scopes reads', async () => {
      const write = input();
      const [a, b] = await Promise.all([h.features.create(write), h.features.create(write)]);
      expect(a).toEqual(b);
      expect(await h.features.customerOf(a.id)).toBe(h.customerId);
      expect(await h.features.customerOf(randomUUID())).toBeNull();
      expect(await h.features.ownerOf(a.id)).toEqual({
        customerId: a.customerId,
        productId: a.productId,
        projectId: a.projectId,
      });
      expect(await h.features.ownerOf(randomUUID())).toBeNull();
      expect(a.version).toBe(1);
      expect(await h.features.create(write)).toEqual(a);
      await expect(h.features.create({ ...write, title: 'Changed' })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      expect(await h.features.list(h.customerId)).toEqual([a]);
      expect(await h.features.get(h.otherCustomerId, a.id)).toBeNull();
      expect(await h.features.list(h.otherCustomerId)).toEqual([]);
      a.title = 'caller mutated';
      expect((await h.features.get(h.customerId, a.id))?.title).toBe(write.title);
    });
    it('checks receipt before stale, retains the old answer after intervening updates and supports move/archive', async () => {
      const feature = await h.features.create(input());
      const update = {
        ...input(),
        id: feature.id,
        baseVersion: 1,
        title: 'Renamed',
        archivedAt: '2026-11-11T00:00:00.000Z',
      };
      const changed = await h.features.update(update);
      expect(changed).toMatchObject({
        title: 'Renamed',
        projectId: update.projectId,
        productId: update.productId,
        version: 2,
        archivedAt: update.archivedAt,
      });
      expect(await h.features.list(h.customerId)).toEqual([]);
      expect(
        await h.features.list(h.customerId, { includeArchived: true, projectId: update.projectId }),
      ).toEqual([changed]);
      expect(
        await h.features.list(h.customerId, { includeArchived: true, productId: randomUUID() }),
      ).toEqual([]);
      const latest = await h.features.update({
        ...update,
        opId: randomUUID(),
        baseVersion: 2,
        archivedAt: null,
      });
      expect(latest.version).toBe(3);
      expect(await h.features.update(update)).toEqual(changed);
      await expect(h.features.update({ ...update, title: 'Mismatch' })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(h.features.update({ ...update, opId: randomUUID() })).rejects.toMatchObject({
        code: 'STALE',
      });
      await expect(
        h.features.update({ ...update, customerId: h.otherCustomerId, opId: randomUUID() }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
    it('deletes all subject content and queues revision and subject unlinks atomically, then replays deletion', async () => {
      const feature = await h.features.create(input());
      const subject = { kind: 'feature' as const, id: feature.id };
      await h.seedContent(subject);
      const write = {
        customerId: h.customerId,
        by: 'person:a',
        opId: randomUUID(),
        id: feature.id,
        baseVersion: 1,
      };
      expect(await h.features.deleteFeature(write)).toEqual({ id: feature.id });
      expect(await h.features.get(h.customerId, feature.id)).toBeNull();
      expect(await h.content(subject)).toEqual({ description: null, revisions: [], notes: [] });
      const ops = await h.ops();
      expect(ops).toHaveLength(2);
      expect(
        ops.map((op) => op.fromKind).toSorted((a, b) => String(a).localeCompare(String(b))),
      ).toEqual(['description_revision', 'feature']);
      expect(
        ops.every(
          (op) => op.op === 'unlink' && op.customerId === h.customerId && op.opId === write.opId,
        ),
      ).toBe(true);
      expect(await h.features.deleteFeature(write)).toEqual({ id: feature.id });
      expect(await h.ops()).toHaveLength(2);
      await expect(h.features.deleteFeature({ ...write, baseVersion: 3 })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
    });
    it('rolls content, outbox and receipt back together and permits a clean retry', async () => {
      const feature = await h.features.create(input());
      const subject = { kind: 'feature' as const, id: feature.id };
      await h.seedContent(subject);
      const before = await h.content(subject);
      const write = {
        customerId: h.customerId,
        by: 'person:a',
        opId: randomUUID(),
        id: feature.id,
        baseVersion: 1,
      };
      h.failNextCommit();
      await expect(h.features.deleteFeature(write)).rejects.toThrow('injected rollback');
      expect(await h.features.get(h.customerId, feature.id)).toEqual(feature);
      expect(await h.content(subject)).toEqual(before);
      expect(await h.ops()).toEqual([]);
      await h.features.deleteFeature(write);
      expect(await h.features.get(h.customerId, feature.id)).toBeNull();
    });
    it('serializes delete racing a new link: no dangling link or silently deleted linked feature', async () => {
      for (const reverse of [false, true]) {
        const feature = await h.features.create(input());
        const workItemId = randomUUID();
        const deleting = {
          customerId: h.customerId,
          opId: randomUUID(),
          by: 'person:a',
          id: feature.id,
          baseVersion: 1,
        };
        const linking = {
          customerId: h.customerId,
          opId: randomUUID(),
          by: 'person:a',
          workItemId,
          featureId: feature.id,
          baseVersion: 0,
        };
        const results = await Promise.allSettled(
          reverse
            ? [h.links.set(linking), h.features.deleteFeature(deleting)]
            : [h.features.deleteFeature(deleting), h.links.set(linking)],
        );
        expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
        const error = results.find((row) => row.status === 'rejected');
        expect(error?.status === 'rejected' ? error.reason : null).toMatchObject({
          code: expect.stringMatching(/^(HAS_WORK_ITEMS|NOT_FOUND)$/),
        });
        const linked = await h.links.get(h.customerId, workItemId);
        const remaining = await h.features.get(h.customerId, feature.id);
        if (linked === null) expect(remaining).toBeNull();
        else expect(remaining?.id).toBe(linked.featureId);
      }
    });
    it('refuses stale and other-customer deletion without removing anything', async () => {
      const feature = await h.features.create(input());
      const write = {
        customerId: h.customerId,
        by: 'person:a',
        opId: randomUUID(),
        id: feature.id,
        baseVersion: 0,
      };
      await expect(h.features.deleteFeature(write)).rejects.toMatchObject({ code: 'STALE' });
      await expect(
        h.features.deleteFeature({
          ...write,
          customerId: h.otherCustomerId,
          opId: randomUUID(),
          baseVersion: 1,
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await h.features.get(h.customerId, feature.id)).toEqual(feature);
      expect(await h.ops()).toEqual([]);
    });
  });
}
