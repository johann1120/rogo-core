import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT_AREA_SYNC_DEPTH } from '../../../src/platform/core/domain/settings/product-subjects.js';
import { AreaSynchronizationService } from '../../../src/product/core/areas/AreaSynchronizationService.js';
import { synchronizationFixture } from './area-synchronization.fixture.js';

describe('Product area synchronization', () => {
  let h: Awaited<ReturnType<typeof synchronizationFixture>>;
  beforeEach(async () => {
    h = await synchronizationFixture();
  });
  it('N=1 Payments publishes one root pair and replays its original operation without another write', async () => {
    const input = h.create(),
      area = await h.service.create(input);
    expect(area).toMatchObject({ title: 'Payments', parentId: null, productId: h.productId });
    expect(h.publisher.calls).toHaveLength(1);
    expect(await h.maps.of(h.repositoryId)).toMatchObject({
      areas: [{ id: 'payments', parent: null }],
    });
    expect(await h.mappings.list(h.write)).toMatchObject([
      { areaId: area.id, repositoryId: h.repositoryId, functionalAreaId: 'payments' },
    ]);
    expect(await h.service.create(input)).toEqual(area);
    expect(h.publisher.calls).toHaveLength(1);
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toHaveLength(1);
    await expect(h.service.create({ ...input, title: 'Another' })).rejects.toMatchObject({
      code: 'OP_MISMATCH',
    });
  });
  it.each([
    'rename',
    'archive',
  ])('fences a parent %s between synchronization and the create transaction', async (edit) => {
    const root = await h.service.create(h.create());
    const add = {
      ...h.write,
      opId: randomUUID(),
      parentId: root.id,
      parentVersion: root.version,
      title: 'Cards',
    };
    const command = { ...h.write, opId: randomUUID(), id: root.id, baseVersion: root.version };
    const create = h.areas.create.bind(h.areas);
    vi.spyOn(h.areas, 'create').mockImplementationOnce(async (...args) => {
      await (edit === 'rename'
        ? h.areas.rename({ ...command, title: 'Billing' })
        : h.areas.archive({ ...command, archived: true }));
      return create(...args);
    });
    await expect(h.service.create(add)).rejects.toMatchObject({ code: 'STALE' });
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toHaveLength(1);
    expect(await h.operations.get(h.customerId, add.opId)).toMatchObject({
      status: 'conflict',
      areaId: null,
    });
  });

  it('serializes concurrent additions and reuses an explicit published identity', async () => {
    const [a, b] = await Promise.all([h.service.create(h.create()), h.service.create(h.create())]);
    expect(a.id).toBe(b.id);
    expect(h.publisher.calls).toHaveLength(1);
    const selected = await h.service.create({
      ...h.write,
      opId: randomUUID(),
      title: 'Payments',
      mapping: { repositoryId: h.repositoryId, functionalAreaId: 'payments' },
    });
    expect(selected.id).toBe(a.id);
    expect(h.publisher.calls).toHaveLength(1);
  });
  it('keeps same ids in different repositories separate and permits deeper custom areas without map writes', async () => {
    const root = await h.service.create(h.create());
    const other = await h.service.create({
      ...h.create(),
      newFunctionalArea: {
        repositoryId: h.otherRepositoryId,
        purpose: 'Charge and reconcile payments.',
      },
    });
    expect(other.id).not.toBe(root.id);
    const child = await h.service.create({
      ...h.write,
      opId: randomUUID(),
      title: 'Mobile',
      parentId: root.id,
    });
    expect(child.parentId).toBe(root.id);
    expect(h.publisher.calls).toHaveLength(2);
    expect((await h.service.choices(h.customerId, h.productId, root.id)).depth).toBe(2);
  });
  it('does not create an enforced root without an explicit repository identity and rejects foreign scope', async () => {
    await expect(
      h.service.create({ ...h.write, opId: randomUUID(), title: 'Unmapped' }),
    ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    await expect(
      h.service.create({
        ...h.create(),
        newFunctionalArea: { repositoryId: randomUUID(), purpose: 'Foreign' },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toEqual([]);
  });
  it('keeps failed publication visibly pending/failed and retries the same operation after restart', async () => {
    const input = h.create();
    h.publisher.failures.push(new Error('Repository offline'));
    await expect(h.service.create(input)).rejects.toThrow('Repository offline');
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toHaveLength(1);
    expect(await h.mappings.list(h.write)).toEqual([]);
    expect(await h.service.status(h.customerId, h.productId)).toMatchObject([
      { status: 'failed', areaId: expect.any(String) },
    ]);
    const restarted = new AreaSynchronizationService(h.deps);
    await restarted.reconcileAll();
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toHaveLength(1);
    expect(await h.mappings.list(h.write)).toHaveLength(1);
    expect(await restarted.create(input)).toMatchObject({ title: 'Payments' });
  });
  it('never records a successful mapping when publication is pending', async () => {
    h.publisher.pending = true;
    const input = h.create();
    await expect(h.service.create(input)).rejects.toMatchObject({ code: 'SYNC_PENDING' });
    expect(await h.mappings.list(h.write)).toEqual([]);
    expect(await h.service.status(h.customerId, h.productId)).toMatchObject([
      { status: 'pending' },
    ]);
    h.publisher.pending = false;
    await h.service.create(input);
    expect(await h.mappings.list(h.write)).toHaveLength(1);
  });
  it('recovers database failure after repository publication without duplicating either side', async () => {
    const record = vi
      .spyOn(h.mappings, 'record')
      .mockRejectedValueOnce(new Error('Database offline'));
    const input = h.create();
    await expect(h.service.create(input)).rejects.toThrow('Database offline');
    expect(h.publisher.calls).toHaveLength(1);
    await h.service.create(input);
    expect(h.publisher.calls).toHaveLength(1);
    expect(record).toHaveBeenCalledTimes(2);
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toHaveLength(1);
  });
  it.each([
    'invalid',
    'unreadable',
  ] as const)('refuses %s map without inventing a pair', async (status) => {
    h.maps.set(h.repositoryId, { status, headSha: 'bad', messages: ['broken'], areas: [] });
    await expect(h.service.create(h.create())).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toEqual([]);
  });
  it('disconnects a depth-two tree including archived areas and keeps free edits local', async () => {
    const at = { level: 'customer' as const, id: h.customerId };
    const set = (depth: number) => h.service.settingWriter().set(at, depth, 'person:a');
    await set(2);
    const root = await h.service.create(h.create());
    const old = await h.service.create({
      ...h.create(),
      title: 'Legacy',
      newFunctionalArea: {
        repositoryId: h.repositoryId,
        purpose: 'Past transactions.',
      },
    });
    await h.areas.archive({
      ...h.write,
      id: old.id,
      opId: randomUUID(),
      baseVersion: old.version,
      archived: true,
    });
    const list = () => h.areas.ofProduct(h.customerId, h.productId);
    const before = await list();
    expect(await h.mappings.list(h.write)).toHaveLength(2);
    await set(0);
    expect(await list()).toEqual(before);
    expect(await h.mappings.list(h.write)).toEqual([]);
    const parent = await h.service.create({ ...h.write, title: 'New', opId: randomUUID() });
    const renamed = await h.service.rename({
      ...h.write,
      id: root.id,
      baseVersion: root.version,
      opId: randomUUID(),
      title: 'Money',
    });
    const moved = await h.service.reparent({
      ...h.write,
      id: root.id,
      baseVersion: renamed.version,
      opId: randomUUID(),
      parentId: parent.id,
    });
    await expect(
      h.service.align({
        ...h.write,
        id: root.id,
        opId: randomUUID(),
        baseVersion: moved.version,
        mapping: { repositoryId: h.repositoryId, functionalAreaId: 'payments' },
      }),
    ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    await expect(h.service.create(h.create())).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    const free = await list();
    await h.service.reconcileAll();
    expect(await list()).toEqual(free);
    expect(h.publisher.calls).toHaveLength(2);
    expect((await h.service.previewDepth(h.customerId, 2))[0]?.gaps.length).toBeGreaterThan(0);
    await expect(set(2)).rejects.toMatchObject({ code: 'invalid_value' });
    expect(await h.service.depth(h.customerId)).toBe(0);
  });
  it('N=2 enforces children and publishes their functional parent', async () => {
    const root = await h.service.create(h.create());
    await h.service.settingWriter().set({ level: 'customer', id: h.customerId }, 2, 'person:a');
    await expect(
      h.service.create({ ...h.write, opId: randomUUID(), parentId: root.id, title: 'Unmapped' }),
    ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    const child = await h.service.create({
      ...h.write,
      opId: randomUUID(),
      parentId: root.id,
      title: 'Cards',
      newFunctionalArea: { repositoryId: h.repositoryId, purpose: 'Card payments.' },
    });
    expect(child.parentId).toBe(root.id);
    expect(h.publisher.calls.at(-1)?.definition).toMatchObject({ id: 'cards', parent: 'payments' });
  });
  it('blocks stronger setting activation with unresolved newly enforced levels', async () => {
    const root = await h.service.create(h.create());
    await h.service.create({ ...h.write, opId: randomUUID(), parentId: root.id, title: 'Custom' });
    await expect(
      h.service.settingWriter().set({ level: 'customer', id: h.customerId }, 2, 'person:a'),
    ).rejects.toMatchObject({ code: 'invalid_value' });
    expect((await h.service.choices(h.customerId, h.productId)).enforcedDepth).toBe(1);
    await expect(
      h.service.settingWriter().set({ level: 'customer', id: h.customerId }, -1, 'person:a'),
    ).rejects.toMatchObject({ code: 'invalid_value' });
  });
  it('serializes depth changes with custom child additions', async () => {
    const root = await h.service.create(h.create());
    const result = await Promise.allSettled([
      h.service.settingWriter().set({ level: 'customer', id: h.customerId }, 2, 'person:a'),
      h.service.create({ ...h.write, opId: randomUUID(), parentId: root.id, title: 'Custom' }),
    ]);
    expect(result[0].status).toBe('fulfilled');
    expect(result[1]).toMatchObject({ status: 'rejected', reason: { code: 'SYNC_CONFLICT' } });
    expect(
      (await h.overrides.list()).find((row) => row.key === PRODUCT_AREA_SYNC_DEPTH.key)?.value,
    ).toBe(2);
  });
  it('renames and reparents mapped areas through one recoverable publication owner', async () => {
    const root = await h.service.create(h.create());
    const other = await h.service.create({
      ...h.create(),
      title: 'Billing',
      newFunctionalArea: { repositoryId: h.repositoryId, purpose: 'Billing operations.' },
    });
    const rename = {
      ...h.write,
      id: root.id,
      baseVersion: root.version,
      opId: randomUUID(),
      title: 'Money',
    };
    const renamed = await h.service.rename(rename);
    expect(
      (await h.maps.of(h.repositoryId))?.areas.find((row) => row.id === 'payments')?.name,
    ).toBe('Money');
    expect(await h.service.rename(rename)).toEqual(renamed);
    const moved = await h.service.reparent({
      ...h.write,
      id: root.id,
      baseVersion: renamed.version,
      opId: randomUUID(),
      parentId: other.id,
    });
    expect(moved.parentId).toBe(other.id);
    expect(
      (await h.maps.of(h.repositoryId))?.areas.find((row) => row.id === 'payments')?.parent,
    ).toBe('billing');
  });
  it('blocks a reparent that would move unmapped descendants into enforced levels', async () => {
    const root = await h.service.create(h.create());
    const custom = await h.service.create({
      ...h.write,
      opId: randomUUID(),
      parentId: root.id,
      title: 'Custom',
    });
    await expect(
      h.service.reparent({
        ...h.write,
        id: custom.id,
        baseVersion: custom.version,
        opId: randomUUID(),
        parentId: null,
      }),
    ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    expect((await h.areas.get(h.customerId, custom.id))?.parentId).toBe(root.id);
  });
  it('reflects map-originated roots after a missed callback and catches rename/reparent without deleting content', async () => {
    h.maps.set(h.repositoryId, {
      status: 'ok',
      headSha: 'map1',
      messages: [],
      areas: [
        { id: 'payments', name: 'Payments', purpose: 'Money', parent: null },
        { id: 'billing', name: 'Billing', purpose: 'Invoices', parent: null },
      ],
    });
    await new AreaSynchronizationService(h.deps).reconcileAll();
    const root = (await h.mappings.list(h.write)).find(
      (row) => row.functionalAreaId === 'payments',
    );
    expect(root).toBeDefined();
    h.maps.set(h.repositoryId, {
      status: 'ok',
      headSha: 'map2',
      messages: [],
      areas: [
        { id: 'billing', name: 'Billing', purpose: 'Invoices', parent: null },
        { id: 'payments', name: 'Money', purpose: 'Money', parent: 'billing' },
      ],
    });
    await h.service.reconcileAll();
    await h.service.settingWriter().set({ level: 'customer', id: h.customerId }, 2, 'person:a');
    expect((await h.areas.get(h.customerId, root?.areaId ?? ''))?.title).toBe('Money');
    h.maps.set(h.repositoryId, { status: 'ok', headSha: 'map3', messages: [], areas: [] });
    await h.service.reconcileAll();
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toHaveLength(2);
    expect(
      (await h.service.status(h.customerId, h.productId)).some((op) => op.status === 'conflict'),
    ).toBe(true);
  });
  it('links an existing unlinked area of the same name instead of reflecting a duplicate', async () => {
    const before = await h.areas.create({
      customerId: h.customerId,
      productId: h.productId,
      title: 'Payments',
      opId: randomUUID(),
      by: 'person:a',
    });
    h.maps.withAreas(h.repositoryId, ['payments'], 'adopt-head');
    await h.service.reconcileAll();
    const areas = await h.areas.ofProduct(h.customerId, h.productId);
    expect(areas.map((area) => area.id)).toEqual([before.id]);
    expect(await h.mappings.list(h.write)).toEqual([
      expect.objectContaining({
        areaId: before.id,
        repositoryId: h.repositoryId,
        functionalAreaId: 'payments',
      }),
    ]);
  });
  it('retries reconciliation failures after startup and callbacks without creating duplicates', async () => {
    h.maps.withAreas(h.repositoryId, ['payments'], 'new-head');
    const original = vi
      .spyOn(h.areas, 'create')
      .mockRejectedValueOnce(new Error('Transient database failure'));
    await h.events.published(h.repositoryId);
    await h.service.drainQueue();
    expect(await h.mappings.list(h.write)).toEqual([]);
    await h.service.reconcileAll();
    expect(await h.mappings.list(h.write)).toHaveLength(1);
    await h.service.reconcileAll();
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toHaveLength(1);
    expect(original).toHaveBeenCalledTimes(2);
  });
  it('keeps refresh publication successful when one subscriber fails', async () => {
    h.events.subscribe(() => {
      throw new Error('Callback failed');
    });
    await expect(h.events.published(h.repositoryId)).resolves.toBeUndefined();
    h.maps.withAreas(h.repositoryId, ['payments'], 'missed');
    await new AreaSynchronizationService(h.deps).reconcileAll();
    expect(await h.mappings.list(h.write)).toHaveLength(1);
  });
  it('converts an idea atomically and resumes its source provenance after publication failure', async () => {
    const idea = await h.deps.ideas.create({
      ...h.write,
      opId: randomUUID(),
      projectId: h.projectId,
      title: 'Payments',
    });
    const input = { ...h.create(), sourceIdea: { id: idea.id, baseVersion: 1 } };
    h.publisher.failures.push(new Error('Offline'));
    await expect(h.service.create(input)).rejects.toThrow('Offline');
    const area = await h.service.create(input);
    expect(area.convertedFromIdeaId).toBe(idea.id);
    expect((await h.deps.ideas.get(h.customerId, idea.id))?.convertedToAreaId).toBe(area.id);
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toHaveLength(1);
  });
  it('aligns an existing custom child without recreating content so stronger enforcement can activate', async () => {
    const root = await h.service.create(h.create());
    const child = await h.service.create({
      ...h.write,
      opId: randomUUID(),
      title: 'Cards',
      parentId: root.id,
    });
    const input = {
      ...h.write,
      opId: randomUUID(),
      id: child.id,
      baseVersion: child.version,
      newFunctionalArea: { repositoryId: h.repositoryId, purpose: 'Card payments.' },
    };
    h.publisher.failures.push(new Error('Repository offline'));
    await expect(h.service.align(input)).rejects.toThrow('Repository offline');
    const aligned = await h.service.align(input);
    expect(aligned.id).toBe(child.id);
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toHaveLength(2);
    await h.service.settingWriter().set({ level: 'customer', id: h.customerId }, 2, 'person:a');
    expect((await h.service.choices(h.customerId, h.productId)).enforcedDepth).toBe(2);
    expect(await h.service.align(input)).toEqual(aligned);
  });
  it('aligns converted idea labels to an explicitly selected functional area while retaining the source', async () => {
    h.maps.set(h.repositoryId, {
      status: 'ok',
      headSha: 'before',
      messages: [],
      areas: [{ id: 'payments', name: 'Payments', purpose: 'Money', parent: null }],
    });
    const idea = await h.deps.ideas.create({
      ...h.write,
      opId: randomUUID(),
      projectId: h.projectId,
      title: 'Customer checkout',
    });
    const area = await h.service.create({
      ...h.write,
      opId: randomUUID(),
      title: idea.title,
      sourceIdea: { id: idea.id, baseVersion: idea.version },
      mapping: { repositoryId: h.repositoryId, functionalAreaId: 'payments' },
    });
    expect(area.title).toBe('Payments');
    expect((await h.deps.ideas.get(h.customerId, idea.id))?.title).toBe('Customer checkout');
    expect(area.convertedFromIdeaId).toBe(idea.id);
  });
  it('blocks competing edits while publication is unfinished and never reverts a superseding direct edit', async () => {
    const root = await h.service.create(h.create());
    const rename = {
      ...h.write,
      opId: randomUUID(),
      id: root.id,
      baseVersion: root.version,
      title: 'Money',
    };
    h.publisher.failures.push(new Error('Offline'));
    await expect(h.service.rename(rename)).rejects.toThrow('Offline');
    const pending = await h.areas.get(h.customerId, root.id);
    expect(pending?.title).toBe('Money');
    await expect(
      h.service.rename({
        ...rename,
        opId: randomUUID(),
        baseVersion: pending?.version ?? 0,
        title: 'Later',
      }),
    ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    await h.service.reconcileAll();
    expect((await h.areas.get(h.customerId, root.id))?.title).toBe('Money');
    const second = {
      ...rename,
      opId: randomUUID(),
      baseVersion: (await h.areas.get(h.customerId, root.id))?.version ?? 0,
      title: 'Second',
    };
    h.publisher.failures.push(new Error('Offline'));
    await expect(h.service.rename(second)).rejects.toThrow('Offline');
    const current = await h.areas.get(h.customerId, root.id);
    await h.areas.rename({
      ...second,
      opId: randomUUID(),
      baseVersion: current?.version ?? 0,
      title: 'Later direct edit',
    });
    const calls = h.publisher.calls.length;
    await new AreaSynchronizationService(h.deps).reconcileAll();
    expect(h.publisher.calls).toHaveLength(calls);
    expect((await h.areas.get(h.customerId, root.id))?.title).toBe('Later direct edit');
    expect(
      (await h.service.status(h.customerId, h.productId)).find((op) => op.opId === second.opId)
        ?.status,
    ).toBe('conflict');
  });
  it('validates canonical mapped definitions before creating/converting or changing product content', async () => {
    await expect(h.service.create({ ...h.create(), title: 'X'.repeat(121) })).rejects.toMatchObject(
      { code: 'SYNC_CONFLICT' },
    );
    await expect(
      h.service.create({
        ...h.create(),
        newFunctionalArea: { repositoryId: h.repositoryId, purpose: 'X'.repeat(501) },
      }),
    ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    await expect(
      h.service.create({
        ...h.create(),
        newFunctionalArea: {
          repositoryId: h.repositoryId,
          functionalAreaId: 'NOT VALID',
          purpose: 'Payments',
        },
      }),
    ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toEqual([]);
    const idea = await h.deps.ideas.create({
      ...h.write,
      opId: randomUUID(),
      projectId: h.projectId,
      title: 'X'.repeat(121),
    });
    await expect(
      h.service.create({
        ...h.create(),
        title: idea.title,
        sourceIdea: { id: idea.id, baseVersion: idea.version },
      }),
    ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    expect((await h.deps.ideas.get(h.customerId, idea.id))?.convertedToAreaId).toBeNull();
    expect(await h.areas.ofProduct(h.customerId, h.productId)).toEqual([]);
    const root = await h.service.create(h.create()),
      calls = h.publisher.calls.length;
    await expect(
      h.service.rename({
        ...h.write,
        opId: randomUUID(),
        id: root.id,
        baseVersion: root.version,
        title: 'X'.repeat(121),
      }),
    ).rejects.toMatchObject({ code: 'SYNC_CONFLICT' });
    expect(await h.areas.get(h.customerId, root.id)).toEqual(root);
    expect(h.publisher.calls).toHaveLength(calls);
    const renamed = await h.service.rename({
      ...h.write,
      opId: randomUUID(),
      id: root.id,
      baseVersion: root.version,
      title: 'Valid title',
    });
    expect(renamed.title).toBe('Valid title');
  });
  it('normalizes a truncated auto id through the shared slug helper', async () => {
    const title = 'a'.repeat(63) + ' ' + 'b'.repeat(8);
    const area = await h.service.create({ ...h.create(), title });
    const mapping = (await h.mappings.list(h.write)).find((row) => row.areaId === area.id);
    expect(mapping?.functionalAreaId).toBe('a'.repeat(63));
  });
});

async function converted() {
  const h = await synchronizationFixture();
  const row = await h.areas.create({ ...h.write, opId: randomUUID(), title: 'Payments' });
  const retained = h.memory.state.areas.get(row.id);
  if (retained === undefined) throw new Error('Missing converted row');
  retained.version = 7;
  retained.updatedAt = '2026-01-02T00:00:00.000Z';
  retained.createdAt = '2026-01-01T00:00:00.000Z';
  const input = {
    ...h.write,
    opId: randomUUID(),
    id: row.id,
    baseVersion: 7,
    newFunctionalArea: {
      repositoryId: h.repositoryId,
      purpose: 'Charge and reconcile payments.',
    },
  };
  return { h, input, before: structuredClone(retained) };
}

describe('offline alignment preserves converted source identity', () => {
  it('same-name alignment preserves source version and timestamps', async () => {
    const { h, input, before } = await converted();
    expect(await h.service.align(input)).toEqual(before);
    expect(await h.areas.get(h.customerId, before.id)).toEqual(before);
    expect(await h.mappings.list(h.write)).toHaveLength(1);
    expect(await h.service.align(input)).toEqual(before);
  });
  it('rejects stale same-name alignment before publishing or writing a mapping', async () => {
    const { h, input, before } = await converted();
    await expect(h.service.align({ ...input, baseVersion: 6 })).rejects.toMatchObject({
      code: 'STALE',
    });
    expect(await h.areas.get(h.customerId, before.id)).toEqual(before);
    expect(h.publisher.calls).toEqual([]);
    expect(await h.mappings.list(h.write)).toEqual([]);
  });
  it('resumes failed publication after restart without a source rename or timestamp bump', async () => {
    const { h, input, before } = await converted();
    h.publisher.failures.push(new Error('Offline'));
    await expect(h.service.align(input)).rejects.toThrow('Offline');
    expect(await h.areas.get(h.customerId, before.id)).toEqual(before);
    await new AreaSynchronizationService(h.deps).reconcileAll();
    expect(await h.areas.get(h.customerId, before.id)).toEqual(before);
    expect(await h.service.align(input)).toEqual(before);
    expect(await h.mappings.list(h.write)).toHaveLength(1);
  });
});
