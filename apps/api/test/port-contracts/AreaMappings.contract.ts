import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { IAreaMappings } from '../../src/product/core/ports/AreaMappings.port.js';
import type { IAreaStore } from '../../src/product/core/ports/AreaStore.port.js';

const input = () => ({
  customerId: randomUUID(),
  productId: randomUUID(),
  by: 'person:a',
  opId: randomUUID(),
});
export function describeAreaMappingsContract(
  name: string,
  factory: () => {
    mappings: IAreaMappings;
    areas: IAreaStore;
    failNextCommit(): void;
  },
): void {
  describe(`IAreaMappings — ${name}`, () => {
    it('normalizes explicit repository scope and replays before validating current state', async () => {
      const h = factory(),
        write = input(),
        repositoryIds = [randomUUID(), randomUUID()].toSorted((a, b) => a.localeCompare(b));
      expect(
        await h.mappings.selectRepositories({
          ...write,
          repositoryIds: [...repositoryIds, repositoryIds[0] ?? ''],
        }),
      ).toEqual(repositoryIds);
      expect(
        await h.mappings.selectRepositories({
          ...write,
          repositoryIds: repositoryIds.toReversed(),
        }),
      ).toEqual(repositoryIds);
      await expect(
        h.mappings.selectRepositories({ ...write, repositoryIds: [] }),
      ).rejects.toMatchObject({ code: 'OP_MISMATCH' });
      expect(await h.mappings.repositories({ ...write, customerId: randomUUID() })).toEqual([]);
    });

    it('lists each participating product once and omits an empty repository selection', async () => {
      const h = factory(),
        write = input(),
        a = randomUUID(),
        b = randomUUID();
      await h.mappings.selectRepositories({ ...write, repositoryIds: [a, b] });
      expect(await h.mappings.scopes()).toEqual([
        { customerId: write.customerId, productId: write.productId },
      ]);
      expect(await h.mappings.scopes(a)).toEqual([
        { customerId: write.customerId, productId: write.productId },
      ]);
      expect(await h.mappings.scopes(randomUUID())).toEqual([]);
      await h.mappings.selectRepositories({ ...write, opId: randomUUID(), repositoryIds: [] });
      expect(await h.mappings.scopes()).toEqual([]);
    });
    it('qualifies functional ids by repository, rejects duplicate mirrors and protects mapped scope', async () => {
      const h = factory(),
        write = input(),
        repositoryIds = [randomUUID(), randomUUID()];
      await h.mappings.selectRepositories({ ...write, repositoryIds });
      const a = await h.areas.create({ ...write, opId: randomUUID(), title: 'A' });
      const b = await h.areas.create({ ...write, opId: randomUUID(), title: 'B' });
      const record = {
        ...write,
        opId: randomUUID(),
        repositoryId: repositoryIds[0] ?? '',
        areaId: a.id,
        functionalAreaId: 'payments',
        revision: 'published-sha',
      };
      const first = await h.mappings.record(record);
      expect(await h.mappings.record(record)).toEqual(first);
      await expect(h.mappings.record({ ...record, revision: 'other' })).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
      await h.mappings.record({
        ...record,
        opId: randomUUID(),
        repositoryId: repositoryIds[1] ?? '',
        areaId: b.id,
      });
      expect(await h.mappings.list(write)).toHaveLength(2);
      await expect(
        h.areas.delete({ ...write, opId: randomUUID(), id: a.id, baseVersion: 1 }),
      ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
      expect(await h.mappings.list({ ...write, productId: randomUUID() })).toEqual([]);
      await expect(
        h.mappings.record({ ...record, opId: randomUUID(), areaId: b.id }),
      ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
      await expect(
        h.mappings.record({ ...record, opId: randomUUID(), functionalAreaId: 'other' }),
      ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
      await expect(
        h.mappings.selectRepositories({ ...write, opId: randomUUID(), repositoryIds: [] }),
      ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    });
    it('clears only the customer mappings and retains the areas and repository selections', async () => {
      const h = factory();
      const first = input(),
        second = input();
      for (const write of [first, second]) {
        const repositoryId = randomUUID();
        await h.mappings.selectRepositories({ ...write, repositoryIds: [repositoryId] });
        const area = await h.areas.create({ ...write, opId: randomUUID(), title: 'A' });
        await h.mappings.record({
          ...write,
          opId: randomUUID(),
          repositoryId,
          areaId: area.id,
          functionalAreaId: 'payments',
          revision: 'sha',
        });
      }
      await h.mappings.clearCustomer(first.customerId);
      await h.mappings.clearCustomer(first.customerId);
      expect(await h.mappings.list(first)).toEqual([]);
      expect(await h.mappings.list(second)).toHaveLength(1);
      expect(await h.mappings.repositories(first)).toHaveLength(1);
      expect(await h.areas.ofProduct(first.customerId, first.productId)).toHaveLength(1);
    });
    it('refuses foreign areas, products, unselected repositories and unpublished identities', async () => {
      const h = factory(),
        write = input(),
        repositoryId = randomUUID();
      await h.mappings.selectRepositories({ ...write, repositoryIds: [repositoryId] });
      const area = await h.areas.create({ ...write, opId: randomUUID(), title: 'A' });
      const record = {
        ...write,
        opId: randomUUID(),
        repositoryId,
        areaId: area.id,
        functionalAreaId: 'payments',
        revision: 'sha',
      };
      for (const patch of [
        { customerId: randomUUID() },
        { productId: randomUUID() },
        { repositoryId: randomUUID() },
      ])
        await expect(h.mappings.record({ ...record, ...patch })).rejects.toMatchObject({
          code: 'NOT_FOUND',
        });
      await expect(h.mappings.record({ ...record, revision: '' })).rejects.toMatchObject({
        code: 'SYNC_CONFLICT',
      });
      expect(await h.mappings.list(write)).toEqual([]);
    });
    it('rolls scope and mapping receipts back with failed writes', async () => {
      const h = factory(),
        write = input(),
        repositoryId = randomUUID();
      h.failNextCommit();
      await expect(
        h.mappings.selectRepositories({ ...write, repositoryIds: [repositoryId] }),
      ).rejects.toThrow('injected rollback');
      expect(await h.mappings.repositories(write)).toEqual([]);
      await h.mappings.selectRepositories({ ...write, repositoryIds: [repositoryId] });
      const area = await h.areas.create({ ...write, opId: randomUUID(), title: 'A' });
      const record = {
        ...write,
        opId: randomUUID(),
        repositoryId,
        areaId: area.id,
        functionalAreaId: 'payments',
        revision: 'sha',
      };
      h.failNextCommit();
      await expect(h.mappings.record(record)).rejects.toThrow('injected rollback');
      expect(await h.mappings.list(write)).toEqual([]);
      await h.mappings.record(record);
      expect(await h.mappings.list(write)).toHaveLength(1);
    });
  });
}
