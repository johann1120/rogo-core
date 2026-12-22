import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IdeaCreate } from '../../src/product/core/ports/IdeaStore.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import type { ProductStoresFactory, ProductStoresHarness } from './product-stores.harness.js';

export function describeIdeaStoreContract(name: string, factory: ProductStoresFactory): void {
  describe(`IIdeaStore — ${name}`, () => {
    let h: ProductStoresHarness;
    beforeEach(async () => {
      h = await factory();
    });
    afterEach(async () => {
      await h.teardown?.();
    });
    const input = (): IdeaCreate => ({
      customerId: h.customerId,
      by: 'person:a',
      opId: randomUUID(),
      projectId: randomUUID(),
      productId: randomUUID(),
      title: 'An idea',
    });
    it('remembers who created an idea, per customer', async () => {
      const a = await h.ideas.create({ ...input(), by: 'auth0|ada' });
      const b = await h.ideas.create({ ...input(), by: 'auth0|grace' });
      expect(await h.ideas.creatorsOf(h.customerId, [a.id, b.id, randomUUID()])).toEqual(
        new Map([
          [a.id, 'auth0|ada'],
          [b.id, 'auth0|grace'],
        ]),
      );
      expect(await h.ideas.creatorsOf(h.otherCustomerId, [a.id])).toEqual(new Map());
      expect(await h.ideas.creatorsOf(h.customerId, [])).toEqual(new Map());
      expect(await h.ideas.get(h.customerId, a.id)).not.toHaveProperty('createdBy');
    });
    it('replays concurrent create, detects payload mismatch and isolates customers', async () => {
      const write = input();
      const [a, b] = await Promise.all([h.ideas.create(write), h.ideas.create(write)]);
      expect(a).toEqual(b);
      expect(await h.ideas.customerOf(a.id)).toBe(h.customerId);
      expect(await h.ideas.customerOf(randomUUID())).toBeNull();
      expect(await h.ideas.ownerOf(a.id)).toEqual({
        customerId: a.customerId,
        productId: a.productId,
        projectId: a.projectId,
      });
      expect(await h.ideas.ownerOf(randomUUID())).toBeNull();
      await expect(h.ideas.create({ ...write, title: 'Different' })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      expect(await h.ideas.list(h.customerId, EVERYONE)).toEqual([a]);
      expect(await h.ideas.get(h.otherCustomerId, a.id)).toBeNull();
      expect(await h.ideas.list(h.otherCustomerId, EVERYONE)).toEqual([]);
      a.title = 'mutated';
      expect((await h.ideas.get(h.customerId, a.id))?.title).toBe(write.title);
    });
    it('converts an idea atomically into an ordinary nested area with all content and provenance', async () => {
      const write = input(),
        idea = await h.ideas.create(write);
      const parent = await h.areas.create({
        customerId: h.customerId,
        productId: write.productId,
        opId: randomUUID(),
        by: write.by,
        title: 'Payments',
      });
      const source = { kind: 'idea' as const, id: idea.id };
      await h.seedContent(source);
      const before = await h.content(source);
      const command = {
        customerId: h.customerId,
        opId: randomUUID(),
        by: write.by,
        id: idea.id,
        baseVersion: 1,
        parentId: parent.id,
      };
      const [area, replay] = await Promise.all([
        h.ideas.convertToArea(command),
        h.ideas.convertToArea(command),
      ]);
      expect(replay).toEqual(area);
      expect(area).toMatchObject({
        parentId: parent.id,
        productId: idea.productId,
        projectId: null,
        title: idea.title,
        convertedFromIdeaId: idea.id,
      });
      expect(await h.content({ kind: 'area', id: area.id })).toEqual(before);
      expect(await h.content(source)).toEqual({ description: null, revisions: [], notes: [] });
      expect((await h.ideas.get(h.customerId, idea.id))?.convertedToAreaId).toBe(area.id);
      expect(await h.ideas.list(h.customerId, EVERYONE)).toEqual([]);
      expect(await h.features.list(h.customerId)).toEqual([]);
      expect(await h.areas.ofProduct(h.customerId, idea.productId)).toHaveLength(2);
      expect(await h.ops()).toMatchObject([
        { op: 'relink', fromKind: 'idea', fromId: idea.id, toKind: 'area', toId: area.id },
      ]);
      await expect(h.ideas.convertToArea({ ...command, parentId: null })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(h.ideas.convertToArea({ ...command, opId: randomUUID() })).rejects.toMatchObject(
        { code: 'ALREADY_CONVERTED' },
      );
    });
    it('rolls back area conversion, refuses foreign parents and permits only one concurrent conversion', async () => {
      const write = input(),
        idea = await h.ideas.create(write);
      const source = { kind: 'idea' as const, id: idea.id };
      await h.seedContent(source);
      const before = await h.content(source);
      const command = {
        customerId: h.customerId,
        opId: randomUUID(),
        by: write.by,
        id: idea.id,
        baseVersion: 1,
        parentId: null,
      };
      const foreign = await h.areas.create({
        customerId: h.otherCustomerId,
        productId: write.productId,
        opId: randomUUID(),
        by: write.by,
        title: 'Foreign',
      });
      await expect(
        h.ideas.convertToArea({ ...command, parentId: foreign.id }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      h.failNextCommit();
      await expect(h.ideas.convertToArea(command)).rejects.toThrow('injected rollback');
      expect(await h.content(source)).toEqual(before);
      expect(await h.areas.ofProduct(h.customerId, write.productId)).toEqual([]);
      const outcomes = await Promise.allSettled([
        h.ideas.convertToArea(command),
        h.ideas.convertToArea({ ...command, opId: randomUUID() }),
      ]);
      expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(await h.areas.ofProduct(h.customerId, write.productId)).toHaveLength(1);
    });
    it('renames and moves with versions; replay precedes stale after another write', async () => {
      const idea = await h.ideas.create(input());
      const write = { ...input(), id: idea.id, title: 'Moved', baseVersion: 1 };
      const changed = await h.ideas.update(write);
      expect(changed).toMatchObject({
        title: 'Moved',
        projectId: write.projectId,
        productId: write.productId,
        version: 2,
      });
      expect(
        await h.ideas.list(h.customerId, EVERYONE, {
          projectId: write.projectId,
          productId: write.productId,
        }),
      ).toEqual([changed]);
      expect(await h.ideas.list(h.customerId, EVERYONE, { projectId: randomUUID() })).toEqual([]);
      await h.ideas.update({ ...write, opId: randomUUID(), baseVersion: 2, title: 'Latest' });
      expect(await h.ideas.update(write)).toEqual(changed);
      await expect(h.ideas.update({ ...write, title: 'Other' })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(h.ideas.update({ ...write, opId: randomUUID() })).rejects.toMatchObject({
        code: 'STALE',
      });
      await expect(
        h.ideas.update({ ...write, customerId: h.otherCustomerId, opId: randomUUID() }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
    it('converts all content and queues relink in one command; replay is the identical feature', async () => {
      const idea = await h.ideas.create(input());
      const source = { kind: 'idea' as const, id: idea.id };
      await h.seedContent(source);
      const before = await h.content(source);
      const write = {
        customerId: h.customerId,
        opId: randomUUID(),
        by: 'person:a',
        id: idea.id,
        baseVersion: 1,
      };
      const [feature, replay] = await Promise.all([
        h.ideas.convertIdea(write),
        h.ideas.convertIdea(write),
      ]);
      expect(replay).toEqual(feature);
      expect(feature).toMatchObject({
        title: idea.title,
        productId: idea.productId,
        projectId: idea.projectId,
        convertedFromIdeaId: idea.id,
        version: 1,
      });
      expect(await h.content({ kind: 'feature', id: feature.id })).toEqual(before);
      expect(await h.content(source)).toEqual({ description: null, revisions: [], notes: [] });
      expect((await h.ideas.get(h.customerId, idea.id))?.convertedToFeatureId).toBe(feature.id);
      expect(await h.ideas.list(h.customerId, EVERYONE)).toEqual([]);
      expect(await h.ideas.list(h.customerId, EVERYONE, { includeConverted: true })).toHaveLength(
        1,
      );
      expect(await h.ops()).toMatchObject([
        {
          op: 'relink',
          fromKind: 'idea',
          fromId: idea.id,
          toKind: 'feature',
          toId: feature.id,
          opId: write.opId,
        },
      ]);
      await expect(h.ideas.convertIdea({ ...write, baseVersion: 2 })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await expect(h.ideas.convertIdea({ ...write, opId: randomUUID() })).rejects.toMatchObject({
        code: 'ALREADY_CONVERTED',
      });
    });
    it('allows exactly one of two different concurrent conversion commands', async () => {
      const idea = await h.ideas.create(input());
      const convert = () =>
        h.ideas.convertIdea({
          customerId: h.customerId,
          opId: randomUUID(),
          by: 'person:a',
          id: idea.id,
          baseVersion: 1,
        });
      const results = await Promise.allSettled([convert(), convert()]);
      expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
      const refused = results.find((row) => row.status === 'rejected');
      expect(refused?.status === 'rejected' ? refused.reason : null).toMatchObject({
        code: 'ALREADY_CONVERTED',
      });
      expect(await h.features.list(h.customerId)).toHaveLength(1);
      expect(await h.ops()).toHaveLength(1);
    });
    it('rolls a conversion back after every staged write, preserving source content and retryability', async () => {
      const idea = await h.ideas.create(input());
      const subject = { kind: 'idea' as const, id: idea.id };
      await h.seedContent(subject);
      const before = await h.content(subject);
      const write = {
        customerId: h.customerId,
        opId: randomUUID(),
        by: 'person:a',
        id: idea.id,
        baseVersion: 1,
      };
      h.failNextCommit();
      await expect(h.ideas.convertIdea(write)).rejects.toThrow('injected rollback');
      expect(await h.ideas.get(h.customerId, idea.id)).toEqual(idea);
      expect(await h.features.list(h.customerId)).toEqual([]);
      expect(await h.content(subject)).toEqual(before);
      expect(await h.ops()).toEqual([]);
      expect((await h.ideas.convertIdea(write)).convertedFromIdeaId).toBe(idea.id);
    });
    it('deletes with versions, outbox and receipt, refusing stale and other-customer commands', async () => {
      const idea = await h.ideas.create(input());
      const subject = { kind: 'idea' as const, id: idea.id };
      await h.seedContent(subject);
      const write = {
        customerId: h.customerId,
        opId: randomUUID(),
        by: 'person:a',
        id: idea.id,
        baseVersion: 1,
      };
      await expect(h.ideas.deleteIdea({ ...write, baseVersion: 0 })).rejects.toMatchObject({
        code: 'STALE',
      });
      await expect(
        h.ideas.convertIdea({ ...write, customerId: h.otherCustomerId }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        h.ideas.deleteIdea({ ...write, customerId: h.otherCustomerId }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await h.ideas.deleteIdea(write)).toEqual({ id: idea.id });
      expect(await h.ideas.deleteIdea(write)).toEqual({ id: idea.id });
      expect(await h.content(subject)).toEqual({ description: null, revisions: [], notes: [] });
      expect(await h.ops()).toHaveLength(2);
      await expect(h.ideas.deleteIdea({ ...write, baseVersion: 2 })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
    });
  });
}
