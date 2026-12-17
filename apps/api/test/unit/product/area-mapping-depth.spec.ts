import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PRODUCT_AREA_SYNC_DEPTH } from '../../../src/platform/core/domain/settings/product-subjects.js';
import { parseSettingValue } from '../../../src/platform/core/domain/settings/value.js';
import {
  mappingPreview,
  requireMappedDepth,
} from '../../../src/product/core/areas/mapping-rules.js';
import { InMemoryAreaStore } from '../../../src/product/core/ports/__fakes__/InMemoryAreaStore.js';

describe('product area mapping depth', () => {
  it('uses the settings registry: nonnegative integer, customer scope, default 2 and guarded writer', () => {
    expect(PRODUCT_AREA_SYNC_DEPTH).toMatchObject({
      default: 2,
      min: 0,
      scopes: ['customer'],
      ownWriter: true,
    });
    for (const value of [-1, 1.5, '2', null])
      expect(parseSettingValue(PRODUCT_AREA_SYNC_DEPTH, value).ok).toBe(false);
    for (const value of [0, 1, 2, 100])
      expect(parseSettingValue(PRODUCT_AREA_SYNC_DEPTH, value)).toEqual({ ok: true, value });
  });
  it('previews newly enforced levels and refuses activation until they are mapped', async () => {
    const scope = { customerId: randomUUID(), productId: randomUUID() },
      repositoryId = randomUUID();
    const store = new InMemoryAreaStore();
    const root = await store.create({
      ...scope,
      opId: randomUUID(),
      by: 'person:a',
      title: 'Payments',
    });
    const child = await store.create({
      ...scope,
      opId: randomUUID(),
      by: 'person:a',
      title: 'Refunds',
      parentId: root.id,
    });
    const rows = [root, child];
    const mappings = [
      { ...scope, repositoryId, areaId: root.id, functionalAreaId: 'payments', revision: 'sha' },
    ];
    expect(mappingPreview(scope, 1, rows, mappings, [repositoryId])).toEqual([]);
    expect(mappingPreview(scope, 2, rows, mappings, [repositoryId])).toEqual([
      { areaId: child.id, depth: 2, reason: 'unmapped' },
    ]);
    expect(() => {
      requireMappedDepth(scope, 2, rows, mappings, [repositoryId]);
    }).toThrow('Resolve newly enforced');
    mappings.push({
      ...scope,
      repositoryId,
      areaId: child.id,
      functionalAreaId: 'refunds',
      revision: 'sha',
    });
    expect(() => {
      requireMappedDepth(scope, 2, rows, mappings, [repositoryId]);
    }).not.toThrow();
    // Reducing N never removes optional deeper mappings.
    expect(mappingPreview(scope, 1, rows, mappings, [repositoryId])).toEqual([]);
    expect(mappings).toHaveLength(2);
    expect(mappingPreview(scope, 1, rows, mappings, [])).toEqual([
      { areaId: root.id, depth: 1, reason: 'unmapped' },
    ]);
  });
  it('ignores an archived area and everything under it', async () => {
    const scope = { customerId: randomUUID(), productId: randomUUID() },
      repositoryId = randomUUID();
    const store = new InMemoryAreaStore();
    const root = await store.create({
      ...scope,
      opId: randomUUID(),
      by: 'person:a',
      title: 'Old root',
    });
    const child = await store.create({
      ...scope,
      opId: randomUUID(),
      by: 'person:a',
      title: 'Old child',
      parentId: root.id,
    });
    const archived = await store.archive({
      customerId: scope.customerId,
      id: root.id,
      baseVersion: root.version,
      archived: true,
      opId: randomUUID(),
      by: 'person:a',
    });
    expect(mappingPreview(scope, 2, [archived, child], [], [repositoryId])).toEqual([]);
    expect(mappingPreview(scope, 2, [root, child], [], [repositoryId])).toHaveLength(2);
  });
  it('requires parent and child identities in the same selected repository', async () => {
    const scope = { customerId: randomUUID(), productId: randomUUID() },
      repositoryId = randomUUID(),
      otherRepositoryId = randomUUID();
    const store = new InMemoryAreaStore();
    const root = await store.create({
      ...scope,
      opId: randomUUID(),
      by: 'person:a',
      title: 'Payments',
    });
    const child = await store.create({
      ...scope,
      opId: randomUUID(),
      by: 'person:a',
      title: 'Refunds',
      parentId: root.id,
    });
    const mappings = [
      { ...scope, repositoryId, areaId: root.id, functionalAreaId: 'payments', revision: 'sha' },
      {
        ...scope,
        repositoryId: otherRepositoryId,
        areaId: child.id,
        functionalAreaId: 'refunds',
        revision: 'sha',
      },
    ];
    expect(
      mappingPreview(scope, 2, [root, child], mappings, [repositoryId, otherRepositoryId]),
    ).toEqual([{ areaId: child.id, depth: 2, reason: 'unmapped_parent' }]);
  });
});
