import { randomUUID } from 'node:crypto';
import {
  type InFlightChangeRequestItem,
  productSubjectPageSchema,
  productTreeSchema,
} from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getInFlightItems } from '../../../src/dispatch/core/ports/InFlightItems.port.js';
import { getAreaSynchronizationService } from '../../../src/product/core/areas/AreaSynchronizationService.js';
import { getProductReadService } from '../../../src/product/core/subjects/ProductReadService.js';
import { getProductWorkService } from '../../../src/product/core/work/ProductWorkService.js';
import { getWorkItemCreator } from '../../../src/work-tracking/core/ports/WorkItemCreator.port.js';
import { EVERYONE } from '../../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from '../_setup.js';

let h: TestHarness;
const { customerId, productId, projectId, clientId, repositoryId } = TEST_IDS;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});
const write = () => ({ customerId, opId: randomUUID(), by: 'ada' });
async function area(title: string, parentId: string | null = null) {
  return h.product.areas.create({ ...write(), productId, title, parentId });
}
async function item(areaIds: string[], title = 'Build payments') {
  return getProductWorkService().createAndLink(
    {
      ...write(),
      productId,
      projectId,
      areaIds,
      by: { kind: 'person', sub: 'ada' },
      draft: {
        customerId,
        clientId,
        projectIds: [projectId],
        title,
        description: 'Details',
        kind: 'request',
        status: 'todo',
        functionalAreas: [],
      },
      keepAttachmentIds: [],
    },
    EVERYONE,
  );
}
async function tree() {
  return productTreeSchema.parse(
    await getProductReadService().tree(customerId, productId, EVERYONE),
  );
}
async function subject(kind: 'product' | 'area', id: string) {
  return productSubjectPageSchema.parse(
    await getProductReadService().subject(customerId, kind, id, EVERYONE),
  );
}
function cr(workItemId: string, number: number, merged = true): InFlightChangeRequestItem {
  const at = new Date().toISOString();
  return {
    type: 'change_request',
    id: randomUUID(),
    number,
    displayNumber: `CR-${String(number)}`,
    title: 'Ship payments',
    workItemId,
    state: 'done',
    done: {
      merged,
      at,
      mergedAt: merged ? at : null,
      prUrl: 'https://example.test/pr/1',
      mergeSha: null,
    },
  } as InFlightChangeRequestItem;
}

describe('Native nested product-area reads', () => {
  it('reads four levels by stable id/full path with unique parent and sibling work rollups', async () => {
    const root = await area('Commerce'),
      child = await area('Payments', root.id),
      leaf = await area('Cards', child.id),
      deep = await area('Refunds', leaf.id),
      sibling = await area('Cash', child.id);
    const work = await item([root.id, deep.id, sibling.id]);
    const read = await tree();
    expect(read.areas.find((row) => row.id === deep.id)).toMatchObject({
      path: ['Commerce', 'Payments', 'Cards', 'Refunds'],
      pathIds: [root.id, child.id, leaf.id, deep.id],
      depth: 4,
      workCount: 1,
      directWorkCount: 1,
    });
    expect(read.areas.find((row) => row.id === child.id)).toMatchObject({
      workCount: 1,
      directWorkCount: 0,
    });
    expect(read.areas.find((row) => row.id === root.id)).toMatchObject({
      workCount: 1,
      directWorkCount: 1,
    });
    expect(read.workItems.map((row) => row.id)).toEqual([work.id]);
    expect(read.workCount).toBe(1);
    expect(read.activity.dots).toHaveLength(1);
    const page = await subject('area', child.id);
    expect(page.productWorkItems).toHaveLength(1);
    expect(page.productWorkItems[0]).toMatchObject({
      item: { id: work.id },
      match: 'descendant',
      matchedAreaIds: expect.arrayContaining([deep.id, sibling.id]),
    });
    expect((await subject('area', root.id)).productWorkItems[0]?.match).toBe('direct');
    const destinations = await getProductReadService().destinations(customerId, EVERYONE);
    expect(destinations).toContainEqual({
      kind: 'area',
      id: deep.id,
      label: 'Test Product / Commerce / Payments / Cards / Refunds',
    });
  });
  it('keeps Uncategorized product context after an empty selection and after removing the last link', async () => {
    const root = await area('Payments'),
      a = await item([]),
      b = await item([root.id]);
    const link = await h.product.links.getAreas(customerId, b.id);
    await getProductWorkService().move(
      {
        ...write(),
        workItemId: b.id,
        productId,
        projectId,
        areaIds: [],
        baseVersion: link?.version ?? 0,
      },
      EVERYONE,
    );
    const read = await tree();
    expect(read.uncategorized.map((row) => row.id).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [a.id, b.id].toSorted((a, b) => a.localeCompare(b)),
    );
    expect(read.workCount).toBe(2);
    expect(read.areas[0]?.workCount).toBe(0);
    expect((await subject('product', productId)).productWorkItems).toHaveLength(2);
  });
  it('reparenting updates paths and ancestor membership without copying links; archived areas retain content/work', async () => {
    const a = await area('A'),
      b = await area('B'),
      child = await area('Child', a.id),
      leaf = await area('Leaf', child.id);
    const work = await item([leaf.id]);
    await h.product.areas.reparent({
      ...write(),
      id: child.id,
      baseVersion: child.version,
      parentId: b.id,
    });
    await h.product.areas.archive({
      ...write(),
      id: leaf.id,
      baseVersion: leaf.version,
      archived: true,
    });
    const read = await tree();
    expect(read.areas.find((row) => row.id === a.id)?.workCount).toBe(0);
    expect(read.areas.find((row) => row.id === b.id)?.workCount).toBe(1);
    expect(read.areas.find((row) => row.id === leaf.id)).toMatchObject({
      path: ['B', 'Child', 'Leaf'],
      archivedAt: expect.any(String),
      workCount: 1,
    });
    expect((await subject('area', b.id)).productWorkItems[0]?.item.id).toBe(work.id);
    expect((await h.product.links.getAreas(customerId, work.id))?.areaIds).toEqual([leaf.id]);
  });
  it('counts every associated and inferred item beyond the old 50-row page', async () => {
    const root = await area('Payments');
    for (let n = 0; n < 55; n += 1) await item([root.id], `Associated ${String(n)}`);
    for (let n = 0; n < 105; n += 1)
      await getWorkItemCreator().create(
        {
          customerId,
          clientId,
          projectIds: [projectId],
          title: `Uncategorized ${String(n)}`,
          description: 'Context only',
          kind: 'request',
          status: 'todo',
          functionalAreas: [],
        },
        { kind: 'person', sub: 'ada' },
        randomUUID(),
        EVERYONE,
      );
    const read = await tree();
    expect(read.workCount).toBe(160);
    expect(read.workItems).toHaveLength(160);
    expect(read.uncategorized).toHaveLength(105);
    expect(read.areas[0]?.workCount).toBe(55);
    expect(read.areas[0]?.activity.more).toBe(47);
    const unstarted = await getProductReadService().unstarted(customerId, EVERYONE, productId);
    expect(unstarted.data).toHaveLength(50);
    expect(unstarted.nextCursor).not.toBeNull();
    const next = await getProductReadService().unstarted(
      customerId,
      EVERYONE,
      productId,
      unstarted.nextCursor ?? undefined,
    );
    expect(next.data).toHaveLength(50);
    expect(new Set([...unstarted.data, ...next.data].map((row) => row.id)).size).toBe(100);
  });
  it('respects authoritative product context and excludes ambiguous cross-product execution work', async () => {
    const otherProductId = randomUUID(),
      otherProjectId = randomUUID();
    const baseProduct = h.store.products.get(productId),
      baseProject = h.store.projects.get(projectId);
    if (baseProduct === undefined || baseProject === undefined)
      throw new Error('Missing organization fixture');
    h.store.products.set(otherProductId, {
      ...baseProduct,
      id: otherProductId,
      name: 'Other product',
    });
    h.store.projects.set(otherProjectId, {
      ...baseProject,
      id: otherProjectId,
      productId: otherProductId,
      name: 'Other project',
    });
    const owned = await item([]);
    const raw = await getWorkItemCreator().create(
      {
        customerId,
        clientId,
        projectIds: [projectId],
        title: 'Ambiguous',
        description: 'Two products',
        kind: 'request',
        status: 'todo',
        functionalAreas: [],
      },
      { kind: 'person', sub: 'ada' },
      randomUUID(),
      EVERYONE,
    );
    const stored = h.workItems.items.get(raw.id);
    if (stored === undefined) throw new Error('Missing work fixture');
    h.workItems.items.set(raw.id, { ...stored, projectIds: [projectId, otherProjectId] });
    const ownedRow = h.workItems.items.get(owned.id);
    if (ownedRow === undefined) throw new Error('Missing associated fixture');
    h.workItems.items.set(owned.id, { ...ownedRow, projectIds: [otherProjectId] });
    expect((await tree()).workItems.map((row) => row.id)).toEqual([owned.id]);
    const other = await getProductReadService().tree(customerId, otherProductId, EVERYONE);
    expect(other.workItems).toEqual([]);
    expect(
      (await getProductReadService().unstarted(customerId, EVERYONE, productId)).data.map(
        (row) => row.id,
      ),
    ).toEqual([owned.id]);
    expect(
      (await getProductReadService().unstarted(customerId, EVERYONE, otherProductId)).data,
    ).toEqual([]);
    await expect(
      getProductReadService().tree(randomUUID(), productId, EVERYONE),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const foreign = await h.product.areas.create({
      ...write(),
      customerId: randomUUID(),
      productId,
      title: 'Foreign',
    });
    await expect(
      getProductReadService().subject(customerId, 'area', foreign.id, EVERYONE),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('uses the same unique work selection for search, activity and merged-only shipped rows', async () => {
    const root = await area('Commerce'),
      a = await area('Cards', root.id),
      b = await area('Cash', root.id),
      work = await item([root.id, a.id, b.id], 'Find this title');
    const merged = cr(work.id, 1),
      completed = cr(work.id, 2, false),
      unrelated = cr(randomUUID(), 3);
    vi.spyOn(getInFlightItems(), 'of').mockResolvedValue([merged, merged, completed, unrelated]);
    const read = await tree(),
      node = read.areas.find((row) => row.id === root.id);
    expect(node?.searchText).toContain(work.displayNumber);
    expect(node?.searchText).toContain('Find this title');
    expect(node?.searchText).toContain('CR-1');
    expect(node?.activity.shippedThisWeek).toBe(1);
    expect(read.activity.shippedThisWeek).toBe(1);
    expect(read.shippedWork.map((row) => row.id)).toEqual([merged.id]);
    expect(read.shippedWork[0]?.directAreaIds).toHaveLength(3);
  });
  it('keeps content/area work readable when activity is unavailable', async () => {
    const root = await area('Payments'),
      work = await item([root.id]);
    await h.product.notes.add({
      ...write(),
      subject: { kind: 'area', id: root.id },
      body: 'Area context',
    });
    vi.spyOn(getInFlightItems(), 'of').mockRejectedValue(new Error('Unavailable'));
    const read = await tree(),
      page = await subject('area', root.id);
    expect(read.activityUnavailable).toBe(true);
    expect(page.activityUnavailable).toBe(true);
    expect(page.notes[0]?.body).toBe('Area context');
    expect(page.productWorkItems[0]?.item.id).toBe(work.id);
    expect(read.areas[0]?.workCount).toBe(1);
  });
  it('repairs all missing work associations while preserving its product tombstone', async () => {
    const root = await area('A'),
      child = await area('B', root.id),
      work = await item([root.id, child.id]);
    const original = await h.product.links.getAreas(customerId, work.id);
    h.workItems.items.delete(work.id);
    expect((await tree()).workCount).toBe(0);
    expect(await h.product.links.getAreas(customerId, work.id)).toMatchObject({
      productId,
      projectId,
      areaIds: [],
      version: (original?.version ?? 0) + 1,
    });
    await tree();
    expect((await h.product.links.getAreas(customerId, work.id))?.version).toBe(
      (original?.version ?? 0) + 1,
    );
  });
  it('shows repository-qualified mappings and pending/conflict synchronization without claiming completion', async () => {
    const root = await area('Payments'),
      child = await area('Custom child', root.id);
    const sync = getAreaSynchronizationService();
    const mapping = {
      customerId,
      productId,
      areaId: root.id,
      repositoryId,
      functionalAreaId: 'payments',
      revision: 'published',
    };
    const choices = vi.spyOn(sync, 'choices').mockResolvedValue({
      depth: 1,
      enforcedDepth: 1,
      repositoryIds: [repositoryId],
      repositories: [
        {
          id: repositoryId,
          name: 'Payments repo',
          map: {
            status: 'ok',
            headSha: 'published',
            messages: [],
            areas: [{ id: 'payments', name: 'Payments', parent: null, purpose: 'Payments' }],
          },
        },
      ],
      eligibleRepositories: [],
      mappings: [mapping],
    });
    const pending = {
      customerId,
      productId,
      opId: 'pending-operation',
      areaId: root.id,
      command: {
        kind: 'rename' as const,
        input: { ...write(), id: root.id, baseVersion: 1, title: 'Billing' },
      },
      digest: 'digest',
      status: 'pending' as const,
      basis: root,
      answer: null,
      error: 'Awaiting publication',
      updatedAt: new Date().toISOString(),
    };
    const status = vi.spyOn(sync, 'status').mockResolvedValue([pending]);
    let read = await tree();
    expect(read.areas.find((row) => row.id === root.id)?.synchronization).toMatchObject({
      enforced: true,
      status: 'pending',
      mappings: [{ repositoryId, functionalAreaId: 'payments', revision: 'published' }],
    });
    expect(read.areas.find((row) => row.id === child.id)?.synchronization).toMatchObject({
      enforced: false,
      status: 'custom',
    });
    expect(read.areaOperations).toMatchObject([{ opId: pending.opId, status: 'pending' }]);
    status.mockResolvedValue([{ ...pending, status: 'conflict', error: 'Definition removed' }]);
    read = await tree();
    expect(read.areas.find((row) => row.id === root.id)?.synchronization.status).toBe('conflict');
    status.mockResolvedValue([]);
    expect((await tree()).areas.find((row) => row.id === root.id)?.synchronization.status).toBe(
      'synced',
    );
    status.mockResolvedValue([pending]);
    choices.mockRejectedValue(new Error('Map unavailable'));
    read = await tree();
    expect(read.areaOperations).toMatchObject([{ opId: pending.opId, status: 'pending' }]);
    expect(read.areas.find((row) => row.id === root.id)?.synchronization.status).toBe('pending');
  });
  it('places each area under its repository and that repository’s project, children by their nearest mapped ancestor', async () => {
    const root = await area('Payments'),
      child = await area('Custom child', root.id),
      loose = await area('Loose');
    const sync = getAreaSynchronizationService();
    vi.spyOn(sync, 'choices').mockResolvedValue({
      depth: 1,
      enforcedDepth: 1,
      repositoryIds: [repositoryId],
      repositories: [],
      eligibleRepositories: [
        { id: repositoryId, projectId, name: 'Payments repo', defaultBranch: 'main' },
      ],
      mappings: [
        {
          customerId,
          productId,
          areaId: root.id,
          repositoryId,
          functionalAreaId: 'payments',
          revision: 'published',
        },
      ],
    });
    vi.spyOn(sync, 'status').mockResolvedValue([]);
    const read = await tree();
    const owner = { id: repositoryId, name: 'Payments repo', projectId };
    expect(read.areas.find((row) => row.id === root.id)?.repository).toEqual(owner);
    expect(read.areas.find((row) => row.id === child.id)?.repository).toEqual(owner);
    expect(read.areas.find((row) => row.id === loose.id)?.repository).toBeNull();
    expect(read.projects.find((row) => row.id === projectId)?.repositories).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: repositoryId })]),
    );
  });
});
