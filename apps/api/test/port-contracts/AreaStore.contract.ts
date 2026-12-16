import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProductStoresFactory, ProductStoresHarness } from './product-stores.harness.js';
export function describeAreaStoreContract(name: string, factory: ProductStoresFactory): void {
  describe(`IAreaStore — ${name}`, () => {
    let h: ProductStoresHarness;
    beforeEach(async () => {
      h = await factory();
    });
    afterEach(async () => {
      await h.teardown?.();
    });
    const input = () => ({
      customerId: h.customerId,
      projectId: randomUUID(),
      title: 'Payments',
      opId: randomUUID(),
      by: 'person:a',
    });
    it('deletes area content and queues attachment cleanup atomically with a replayable receipt', async () => {
      const write = {
        customerId: h.customerId,
        productId: randomUUID(),
        title: 'Payments',
        opId: randomUUID(),
        by: 'person:a',
      };
      const area = await h.areas.create(write);
      const subject = { kind: 'area' as const, id: area.id };
      await h.seedContent(subject);
      const before = await h.content(subject);
      const remove = { ...write, id: area.id, baseVersion: 1, opId: randomUUID() };
      h.failNextCommit();
      await expect(h.areas.delete(remove)).rejects.toThrow('injected rollback');
      expect(await h.content(subject)).toEqual(before);
      expect(await h.areas.delete(remove)).toEqual({ id: area.id });
      expect(await h.areas.delete(remove)).toEqual({ id: area.id });
      expect(await h.areas.get(h.customerId, area.id)).toBeNull();
      expect(await h.content(subject)).toEqual({ description: null, revisions: [], notes: [] });
      expect(await h.ops()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ op: 'unlink', fromKind: 'area', fromId: area.id }),
        ]),
      );
    });
    it('replays writes before stale checks, refuses duplicates and scopes access', async () => {
      const write = input(),
        area = await h.areas.create(write);
      expect(await h.areas.create(write)).toEqual(area);
      await expect(h.areas.create({ ...write, title: 'Other' })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(h.areas.create({ ...write, opId: randomUUID() })).rejects.toMatchObject({
        code: 'NAME_TAKEN',
      });
      expect(await h.areas.list(h.otherCustomerId, write.projectId)).toEqual([]);
      const rename = {
        ...write,
        id: area.id,
        baseVersion: 1,
        opId: randomUUID(),
        title: 'Billing',
      };
      const renamed = await h.areas.rename(rename);
      expect(renamed).toMatchObject({ title: 'Billing', version: 2 });
      expect(await h.areas.rename(rename)).toEqual(renamed);
      await expect(h.areas.rename({ ...rename, opId: randomUUID() })).rejects.toMatchObject({
        code: 'STALE',
      });
      await expect(
        h.areas.rename({
          ...rename,
          customerId: h.otherCustomerId,
          opId: randomUUID(),
          baseVersion: 2,
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const remove = { ...rename, opId: randomUUID(), baseVersion: 2 };
      expect(await h.areas.delete(remove)).toEqual({ id: area.id });
      expect(await h.areas.delete(remove)).toEqual({ id: area.id });
    });
    const productInput = () => ({
      customerId: h.customerId,
      productId: randomUUID(),
      title: 'Payments',
      opId: randomUUID(),
      by: 'person:a',
    });
    it.each([
      'rename',
      'archive',
    ])('checks the parent version under the write lock after replay, even across a racing %s', async (edit) => {
      const write = productInput();
      const parent = await h.areas.create(write);
      const add = {
        ...write,
        opId: randomUUID(),
        title: 'Child',
        parentId: parent.id,
        parentVersion: parent.version,
      };
      const created = await h.areas.create(add, 1);
      const command = { ...write, opId: randomUUID(), id: parent.id, baseVersion: parent.version };
      await (edit === 'rename'
        ? h.areas.rename({ ...command, title: 'Billing' })
        : h.areas.archive({ ...command, archived: true }));
      await expect(h.areas.create({ ...add, opId: randomUUID() }, 1)).rejects.toMatchObject({
        code: 'STALE',
      });
      expect(await h.areas.create(add, 2)).toEqual(created);
      await expect(
        h.areas.create({ ...add, parentVersion: parent.version + 1 }, 1),
      ).rejects.toMatchObject({ code: 'OP_MISMATCH' });
      expect(await h.areas.ofProduct(write.customerId, write.productId)).toHaveLength(2);
    });
    it('checks synchronized levels and every archived ancestor under the create lock', async () => {
      const write = productInput();
      const root = await h.areas.create(write);
      const add = { ...write, opId: randomUUID(), parentId: root.id };
      await expect(h.areas.create(add, 2)).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
      const child = await h.areas.create({ ...add, opId: randomUUID() }, 1);
      await h.areas.archive({
        ...write,
        id: root.id,
        opId: randomUUID(),
        baseVersion: root.version,
        archived: true,
      });
      await expect(
        h.areas.create(
          { ...write, opId: randomUUID(), parentId: child.id, parentVersion: child.version },
          1,
        ),
      ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
      expect(await h.areas.ofProduct(write.customerId, write.productId)).toHaveLength(2);
    });
    it('owns product-scoped arbitrary-depth areas and preserves duplicate subject identities', async () => {
      const write = productInput();
      const root = await h.areas.create(write);
      const duplicate = await h.areas.create({ ...write, opId: randomUUID() });
      expect(duplicate.id).not.toBe(root.id);
      let parentId = root.id;
      for (let depth = 0; depth < 12; depth += 1) {
        const child = await h.areas.create({ ...write, opId: randomUUID(), parentId });
        expect(child).toMatchObject({ productId: write.productId, parentId, projectId: null });
        parentId = child.id;
      }
      expect(await h.areas.ofProduct(write.customerId, write.productId)).toHaveLength(14);
      expect(await h.areas.ofProduct(h.otherCustomerId, write.productId)).toEqual([]);
      expect(await h.areas.ofProduct(write.customerId, randomUUID())).toEqual([]);
      expect(await h.areas.get(h.otherCustomerId, root.id)).toBeNull();
      expect(await h.areas.customerOf(root.id)).toBe(write.customerId);
      expect(await h.areas.customerOf(randomUUID())).toBeNull();
      expect(await h.areas.ownerOf(root.id)).toEqual({
        customerId: root.customerId,
        productId: root.productId,
        projectId: root.projectId,
      });
      expect(await h.areas.ownerOf(randomUUID())).toBeNull();
      const snapshot = await h.areas.get(write.customerId, root.id);
      expect(snapshot).toEqual(root);
      if (snapshot !== null) snapshot.title = 'Changed client copy';
      expect(await h.areas.get(write.customerId, root.id)).toEqual(root);
      await expect(
        h.areas.reparent({
          ...write,
          opId: randomUUID(),
          id: root.id,
          baseVersion: 1,
          parentId,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_PARENT' });
    });
    it('checks parent integrity at create/reparent and protects children from deletion', async () => {
      const write = productInput();
      const root = await h.areas.create(write);
      const child = await h.areas.create({ ...write, opId: randomUUID(), parentId: root.id });
      const foreign = await h.areas.create({ ...productInput(), customerId: h.otherCustomerId });
      const otherProduct = await h.areas.create(productInput());
      for (const parentId of [foreign.id, otherProduct.id, randomUUID()]) {
        await expect(
          h.areas.create({ ...write, opId: randomUUID(), parentId }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(
          h.areas.reparent({
            ...write,
            opId: randomUUID(),
            id: child.id,
            baseVersion: 1,
            parentId,
          }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
      await expect(
        h.areas.reparent({
          ...write,
          opId: randomUUID(),
          id: root.id,
          baseVersion: 1,
          parentId: root.id,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_PARENT' });
      await expect(
        h.areas.delete({ ...write, id: root.id, baseVersion: 1, opId: randomUUID() }),
      ).rejects.toMatchObject({ code: 'HAS_CHILDREN' });
      const move = { ...write, id: child.id, baseVersion: 1, opId: randomUUID(), parentId: null };
      const moved = await h.areas.reparent(move);
      expect(moved).toMatchObject({ parentId: null, version: 2 });
      expect(await h.areas.reparent(move)).toEqual(moved);
      await expect(h.areas.reparent({ ...move, parentId: root.id })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(h.areas.reparent({ ...move, opId: randomUUID() })).rejects.toMatchObject({
        code: 'STALE',
      });
      await h.areas.delete({ ...write, id: root.id, baseVersion: 1, opId: randomUUID() });
      expect(await h.areas.get(write.customerId, root.id)).toBeNull();
    });
    it('serializes concurrent reparenting so two valid requests cannot create a cycle', async () => {
      const write = productInput();
      const a = await h.areas.create(write);
      const b = await h.areas.create({ ...write, opId: randomUUID() });
      const results = await Promise.allSettled([
        h.areas.reparent({
          ...write,
          opId: randomUUID(),
          id: a.id,
          baseVersion: 1,
          parentId: b.id,
        }),
        h.areas.reparent({
          ...write,
          opId: randomUUID(),
          id: b.id,
          baseVersion: 1,
          parentId: a.id,
        }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toMatchObject([
        { reason: { code: 'INVALID_PARENT' } },
      ]);
      const [left, right] = await Promise.all([
        h.areas.get(write.customerId, a.id),
        h.areas.get(write.customerId, b.id),
      ]);
      expect(left?.parentId === b.id && right?.parentId === a.id).toBe(false);
    });
    it('archives with receipts and rolls hierarchy writes back atomically', async () => {
      const write = productInput();
      const root = await h.areas.create(write);
      const child = await h.areas.create({ ...write, opId: randomUUID(), parentId: root.id });
      const archive = {
        ...write,
        id: child.id,
        baseVersion: 1,
        opId: randomUUID(),
        archived: true,
      };
      const archived = await h.areas.archive(archive);
      expect(archived).toMatchObject({ version: 2, parentId: root.id });
      expect(archived.archivedAt).not.toBeNull();
      expect(await h.areas.archive(archive)).toEqual(archived);
      await expect(h.areas.archive({ ...archive, archived: false })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(h.areas.archive({ ...archive, opId: randomUUID() })).rejects.toMatchObject({
        code: 'STALE',
      });
      const restore = { ...archive, archived: false, baseVersion: 2, opId: randomUUID() };
      expect(await h.areas.archive(restore)).toMatchObject({ version: 3, archivedAt: null });
      const move = { ...write, id: child.id, baseVersion: 3, opId: randomUUID(), parentId: null };
      h.failNextCommit();
      await expect(h.areas.reparent(move)).rejects.toThrow('injected rollback');
      expect(await h.areas.get(write.customerId, child.id)).toMatchObject({
        parentId: root.id,
        version: 3,
      });
      const moved = await h.areas.reparent(move);
      expect(await h.areas.reparent(move)).toEqual(moved);
    });
    it('retains linked areas until their whole work association is removed', async () => {
      const write = productInput();
      const area = await h.areas.create(write);
      const work = {
        ...write,
        opId: randomUUID(),
        workItemId: randomUUID(),
        projectId: randomUUID(),
        areaIds: [area.id],
        baseVersion: 0,
      };
      await h.links.replaceAreas(work);
      const remove = { ...write, opId: randomUUID(), id: area.id, baseVersion: 1 };
      await expect(h.areas.delete(remove)).rejects.toMatchObject({ code: 'HAS_WORK_ITEMS' });
      await h.links.replaceAreas({ ...work, opId: randomUUID(), areaIds: [], baseVersion: 1 });
      expect(await h.areas.delete(remove)).toEqual({ id: area.id });
      expect(await h.areas.delete(remove)).toEqual({ id: area.id });
    });
    it('assigns General once, keeps rename/archive in their Area and validates destination scope', async () => {
      const write = input(),
        productId = randomUUID();
      const a = await h.features.create({ ...write, productId });
      const b = await h.features.create({ ...write, productId, opId: randomUUID(), title: 'B' });
      expect(a.areaId).toBe(b.areaId);
      expect(await h.areas.list(h.customerId, write.projectId)).toMatchObject([
        { id: a.areaId, title: 'General' },
      ]);
      const area = await h.areas.create({ ...write, opId: randomUUID() });
      const move = {
        ...write,
        id: a.id,
        productId,
        opId: randomUUID(),
        baseVersion: 1,
        areaId: area.id,
      };
      const moved = await h.features.update(move);
      expect(moved.areaId).toBe(area.id);
      const rename = {
        customerId: h.customerId,
        by: write.by,
        opId: randomUUID(),
        id: a.id,
        baseVersion: 2,
        title: 'Renamed',
      };
      expect((await h.features.update(rename)).areaId).toBe(area.id);
      await expect(
        h.areas.delete({ ...write, opId: randomUUID(), id: area.id, baseVersion: 1 }),
      ).rejects.toMatchObject({ code: 'HAS_FEATURES' });
      const foreign = await h.areas.create({ ...input(), customerId: h.otherCustomerId });
      await expect(
        h.features.create({ ...write, productId, opId: randomUUID(), areaId: foreign.id }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const other = await h.areas.create(input());
      await expect(
        h.features.update({ ...move, opId: randomUUID(), baseVersion: 3, areaId: other.id }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const projectId = randomUUID();
      const across = await h.features.update({
        ...rename,
        opId: randomUUID(),
        baseVersion: 3,
        projectId,
        productId,
      });
      expect(across.areaId).not.toBe(area.id);
      expect(await h.areas.list(h.customerId, projectId)).toMatchObject([
        { id: across.areaId, title: 'General' },
      ]);
    });
    it('rolls Area mutation and receipt back together', async () => {
      const write = input();
      h.failNextCommit();
      await expect(h.areas.create(write)).rejects.toThrow('injected rollback');
      expect(await h.areas.list(h.customerId, write.projectId)).toEqual([]);
      const area = await h.areas.create(write);
      expect(await h.areas.create(write)).toEqual(area);
    });
    it('converts a project Idea to a Feature in General', async () => {
      const write = { ...input(), productId: randomUUID() };
      const idea = await h.ideas.create(write);
      const feature = await h.ideas.convertIdea({
        ...write,
        opId: randomUUID(),
        id: idea.id,
        baseVersion: 1,
      });
      expect(feature.projectId).toBe(idea.projectId);
      expect(await h.areas.list(h.customerId, idea.projectId)).toMatchObject([
        { id: feature.areaId, title: 'General' },
      ]);
    });
  });
}
