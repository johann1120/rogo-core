import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getIntakeActions } from '../../../src/change-requests/core/ports/IntakeActions.port.js';
import { getOrgDirectory } from '../../../src/organization/core/ports/OrgDirectory.port.js';
import { getAreaStore } from '../../../src/product/core/ports/AreaStore.port.js';
import { getFeatureLinkStore } from '../../../src/product/core/ports/FeatureLinkStore.port.js';
import { getProductReceipts } from '../../../src/product/core/ports/ProductReceipts.port.js';
import { ProductWorkService } from '../../../src/product/core/work/ProductWorkService.js';
import { getAttachmentAccess } from '../../../src/work-tracking/core/ports/AttachmentAccess.port.js';
import { getAttachments } from '../../../src/work-tracking/core/ports/Attachments.port.js';
import { getWorkItemCreator } from '../../../src/work-tracking/core/ports/WorkItemCreator.port.js';
import { getWorkItemEdits } from '../../../src/work-tracking/core/ports/WorkItemEdits.port.js';
import { getWorkItemOrders } from '../../../src/work-tracking/core/ports/WorkItemOrders.port.js';
import { getWorkItemReader } from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { getWorkItemStore } from '../../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { RequestCancellationService } from '../../../src/work-tracking/core/work-items/request-cancellation.js';
import { EVERYONE } from '../../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});
const { customerId, productId, projectId, clientId } = TEST_IDS;
function service() {
  return new ProductWorkService({
    edits: getWorkItemEdits,
    cancellation: new RequestCancellationService(),
    orders: getWorkItemOrders,
    org: getOrgDirectory(),
    areas: getAreaStore(),
    links: getFeatureLinkStore(),
    receipts: getProductReceipts(),
    creator: getWorkItemCreator,
    reader: getWorkItemReader(),
    attachments: getAttachments(),
    access: getAttachmentAccess,
    intake: getIntakeActions,
    logger: { warn: vi.fn() },
  });
}
async function input() {
  const area = await h.product.areas.create({
    customerId,
    productId,
    title: 'Payments',
    opId: randomUUID(),
    by: 'ada',
  });
  return {
    customerId,
    productId,
    projectId,
    areaIds: [area.id],
    opId: randomUUID(),
    by: { kind: 'person' as const, sub: 'ada' },
    draft: {
      kind: 'request' as const,
      status: 'todo' as const,
      customerId,
      clientId,
      projectIds: [projectId],
      title: 'Build a part',
      description: 'A request',
      functionalAreas: [],
    },
    keepAttachmentIds: [] as string[],
  };
}
const once = () => getWorkItemReader().list(customerId, { limit: 100 }, EVERYONE);
async function file(owner: { kind: 'product' | 'area' | 'idea'; id: string }) {
  const attachments = getAttachments();
  const uploaded = await attachments.upload(
    { kind: 'person', sub: 'ada' },
    { customerId, filename: 'proof.txt', contentType: 'text/plain', content: Buffer.from('Proof') },
  );
  await attachments.link(customerId, owner, [uploaded.id]);
  return uploaded.id;
}

describe('ProductWorkService recovery and scope', () => {
  it('recovers a committed create with a lost reply without a duplicate work item', async () => {
    const args = await input();
    const creator = getWorkItemCreator();
    const original = creator.create.bind(creator);
    vi.spyOn(creator, 'create').mockImplementationOnce(async (...values) => {
      await original(...values);
      throw new Error('reply lost');
    });
    await expect(service().create(args, EVERYONE)).rejects.toThrow('reply lost');
    expect(await once()).toHaveLength(1);
    const orphan = (await once())[0];
    const result = await service().create(args, EVERYONE);
    expect(result.id).toBe(orphan?.id);
    expect(await once()).toHaveLength(1);
    expect(await h.product.links.getAreas(customerId, result.id)).toMatchObject({
      productId,
      areaIds: args.areaIds,
    });
  });
  it.each([
    'context',
    'areas',
    'attachments',
    'detail',
    'intake',
  ] as const)('resumes %s failure with one work item and product association', async (stage) => {
    const args = await input();
    if (stage === 'context')
      vi.spyOn(getFeatureLinkStore(), 'replaceAreas').mockRejectedValueOnce(
        new Error('interrupted'),
      );
    if (stage === 'areas') {
      const links = getFeatureLinkStore(),
        original = links.replaceAreas.bind(links);
      vi.spyOn(links, 'replaceAreas')
        .mockImplementationOnce((write) => original(write))
        .mockRejectedValueOnce(new Error('interrupted'));
    }
    if (stage === 'attachments')
      vi.spyOn(getAttachments(), 'link').mockRejectedValueOnce(new Error('interrupted'));
    if (stage === 'detail')
      vi.spyOn(getWorkItemReader(), 'detail').mockRejectedValueOnce(new Error('interrupted'));
    if (stage === 'intake')
      vi.spyOn(getIntakeActions(), 'start').mockRejectedValueOnce(new Error('interrupted'));
    await expect(service().create(args, EVERYONE)).rejects.toThrow('interrupted');
    const rows = await once();
    expect(rows).toHaveLength(1);
    if (stage === 'areas')
      expect(await h.product.links.getAreas(customerId, rows[0]?.id ?? '')).toMatchObject({
        productId,
        areaIds: [],
        version: 1,
      });
    const result = await service().create(args, EVERYONE);
    expect(await once()).toHaveLength(1);
    expect(await h.product.links.getAreas(customerId, result.id)).toMatchObject({
      productId,
      projectId,
      areaIds: args.areaIds,
    });
    expect(await getIntakeActions().latestFor(customerId, result.id)).not.toBeNull();
  });
  it('supports concurrent retries, restart and normalized area/file sets; changed commands are refused', async () => {
    const args = await input();
    const [a, b] = await Promise.all([
      service().create(args, EVERYONE),
      service().create({ ...args, areaIds: [...args.areaIds, ...args.areaIds] }, EVERYONE),
    ]);
    expect(a.id).toBe(b.id);
    expect(await once()).toHaveLength(1);
    expect((await service().create(args, EVERYONE)).id).toBe(a.id);
    for (const changed of [
      { ...args, areaIds: [] },
      { ...args, draft: { ...args.draft, title: 'Changed' } },
      { ...args, keepAttachmentIds: [randomUUID()] },
    ])
      await expect(service().create(changed, EVERYONE)).rejects.toMatchObject({
        code: 'OP_MISMATCH',
      });
  });
  it('does not restart intake when its start committed but the reply was lost', async () => {
    const args = await input();
    const actions = getIntakeActions(),
      original = actions.start.bind(actions);
    const start = vi.spyOn(actions, 'start').mockImplementationOnce(async (...values) => {
      await original(...values);
      throw new Error('reply lost');
    });
    await expect(service().create(args, EVERYONE)).rejects.toThrow('reply lost');
    await service().create(args, EVERYONE);
    expect(start).toHaveBeenCalledTimes(1);
  });
  it('createAndLink files Uncategorized product work without starting intake', async () => {
    const args = { ...(await input()), areaIds: [] };
    const start = vi.spyOn(getIntakeActions(), 'start');
    const item = await service().createAndLink(args, EVERYONE);
    expect(await h.product.links.getAreas(customerId, item.id)).toMatchObject({
      productId,
      projectId,
      areaIds: [],
    });
    expect(start).not.toHaveBeenCalled();
  });
  it('files a draft without execution projects under the selected project', async () => {
    const args = await input();
    const item = await service().create(
      { ...args, draft: { ...args.draft, projectIds: [] } },
      EVERYONE,
    );
    expect((await getWorkItemReader().detail(customerId, item.id, EVERYONE))?.projectIds).toEqual([
      projectId,
    ]);
    expect(await h.product.links.getAreas(customerId, item.id)).toMatchObject({ projectId });
  });
  it('rejects a foreign product, project, customer, area, initiative or mismatched draft execution context before creating', async () => {
    const args = await input();
    const foreign = await h.product.areas.create({
      customerId,
      productId: randomUUID(),
      title: 'Other product',
      opId: randomUUID(),
      by: 'ada',
    });
    const creator = vi.spyOn(getWorkItemCreator(), 'create');
    for (const changed of [
      { ...args, productId: randomUUID() },
      { ...args, projectId: randomUUID() },
      { ...args, customerId: randomUUID() },
      { ...args, areaIds: [foreign.id] },
      { ...args, areaIds: [randomUUID()] },
    ])
      await expect(service().create(changed, EVERYONE)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    await expect(
      service().create({ ...args, draft: { ...args.draft, kind: 'initiative' } }, EVERYONE),
    ).rejects.toMatchObject({ problems: expect.any(Array) });
    await expect(
      service().create({ ...args, draft: { ...args.draft, projectIds: [randomUUID()] } }, EVERYONE),
    ).rejects.toThrow('Use the selected execution project');
    expect(creator).not.toHaveBeenCalled();
  });
  it('offers deduplicated product/selected-area files and copies only confirmed files', async () => {
    const args = await input(),
      areaId = args.areaIds[0] ?? '';
    const selected = await file({ kind: 'product', id: productId });
    const ignored = await file({ kind: 'area', id: areaId });
    await getAttachments().link(customerId, { kind: 'area', id: areaId }, [selected]);
    const choices = await service().attachmentChoices(
      customerId,
      productId,
      args.areaIds,
      EVERYONE,
    );
    expect(choices.map((row) => row.id).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [selected, ignored].toSorted((a, b) => a.localeCompare(b)),
    );
    const item = await service().createAndLink(
      {
        ...args,
        keepAttachmentIds: [selected, selected],
      },
      EVERYONE,
    );
    const files = await getAttachments().ofOwner({ kind: 'work_item', id: item.id });
    expect(files.map((row) => row.id)).toEqual([selected]);
    expect(
      (await service().createAndLink({ ...args, keepAttachmentIds: [selected] }, EVERYONE)).id,
    ).toBe(item.id);
  });
  it('accepts explicitly confirmed fresh uploads owned by this person and a colleague’s, and refuses another customer’s', async () => {
    const args = await input();
    const attachments = getAttachments();
    const own = await attachments.upload(args.by, {
      customerId,
      filename: 'draft.txt',
      contentType: 'text/plain',
      content: Buffer.from('Draft'),
    });
    const other = await attachments.upload(
      { kind: 'person', sub: 'someone-else' },
      {
        customerId,
        filename: 'other.txt',
        contentType: 'text/plain',
        content: Buffer.from('Other'),
      },
    );
    const foreign = await attachments.upload(args.by, {
      customerId: randomUUID(),
      filename: 'foreign.txt',
      contentType: 'text/plain',
      content: Buffer.from('Foreign'),
    });
    await expect(
      service().create(
        {
          ...args,
          draft: { ...args.draft, attachmentIds: [foreign.id] },
          keepAttachmentIds: [foreign.id],
        },
        EVERYONE,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const item = await service().createAndLink(
      {
        ...args,
        draft: { ...args.draft, attachmentIds: [own.id, other.id] },
        keepAttachmentIds: [own.id, other.id],
      },
      EVERYONE,
    );
    expect(
      (await attachments.ofOwner({ kind: 'work_item', id: item.id })).map((file) => file.id),
    ).toEqual([own.id, other.id]);
  });
  it('offers the converted idea source while its file relinking is pending', async () => {
    const args = await input(),
      areaId = args.areaIds[0] ?? '',
      ideaId = randomUUID();
    const area = h.product.memory.state.areas.get(areaId);
    if (area === undefined) throw new Error('Missing area fixture');
    h.product.memory.state.areas.set(areaId, { ...area, convertedFromIdeaId: ideaId });
    const inherited = await file({ kind: 'idea', id: ideaId });
    const choices = await service().attachmentChoices(
      customerId,
      productId,
      args.areaIds,
      EVERYONE,
    );
    expect(choices.map((row) => row.id)).toContain(inherited);
    const item = await service().createAndLink(
      { ...args, keepAttachmentIds: [inherited] },
      EVERYONE,
    );
    expect(
      (await getAttachments().ofOwner({ kind: 'work_item', id: item.id })).map((row) => row.id),
    ).toEqual([inherited]);
  });
  it('refuses files outside confirmed owners, including bypass through draft attachment ids or inline images', async () => {
    const args = await input();
    const unselected = await file({ kind: 'area', id: randomUUID() });
    const creator = vi.spyOn(getWorkItemCreator(), 'create');
    await expect(
      service().create({ ...args, keepAttachmentIds: [unselected] }, EVERYONE),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service().create(
        { ...args, draft: { ...args.draft, attachmentIds: [unselected] } },
        EVERYONE,
      ),
    ).rejects.toThrow('Confirm every attachment');
    await expect(
      service().create(
        {
          ...args,
          draft: { ...args.draft, description: `![file](attachment:${unselected})` },
        },
        EVERYONE,
      ),
    ).rejects.toThrow('Confirm every attachment');
    expect(creator).not.toHaveBeenCalled();
  });
  it('refuses missing work or a foreign execution target before editing its area set', async () => {
    const args = await input(),
      work = service();
    const item = await work.createAndLink(args, EVERYONE);
    const edit = {
      customerId,
      productId,
      projectId,
      workItemId: item.id,
      areaIds: [],
      baseVersion: 2,
      opId: randomUUID(),
      by: 'ada',
    };
    await expect(work.move({ ...edit, workItemId: randomUUID() }, EVERYONE)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(work.move({ ...edit, projectId: randomUUID() }, EVERYONE)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(work.move({ ...edit, customerId: randomUUID() }, EVERYONE)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(await h.product.links.getAreas(customerId, item.id)).toMatchObject({
      areaIds: args.areaIds,
      version: 2,
    });
  });
  it('edits whole area sets with stale refusal and does not overwrite later edits on create retry', async () => {
    const args = await input(),
      work = service();
    const item = await work.createAndLink(args, EVERYONE);
    const link = await h.product.links.getAreas(customerId, item.id);
    const edit = {
      customerId,
      productId,
      projectId,
      workItemId: item.id,
      areaIds: [],
      baseVersion: link?.version ?? 0,
      opId: randomUUID(),
      by: 'ada',
    };
    const empty = await work.move(edit, EVERYONE);
    expect(empty.areaIds).toEqual([]);
    expect(await work.move(edit, EVERYONE)).toEqual(empty);
    await expect(
      work.move({ ...edit, opId: randomUUID(), areaIds: args.areaIds }, EVERYONE),
    ).rejects.toMatchObject({ code: 'STALE' });
    await work.createAndLink(args, EVERYONE);
    expect(await h.product.links.getAreas(customerId, item.id)).toEqual(empty);
  });
});

it('resumes ordered parts after interruption, rejects changes and starts intake only after linking', async () => {
  const base = await input();
  const second = randomUUID();
  const project = h.store.projects.get(projectId);
  if (!project) throw new Error('Missing project');
  h.store.projects.set(second, { ...project, id: second, name: 'Second' });
  const repository = h.store.repositories.get(TEST_IDS.repositoryId);
  if (!repository) throw new Error('Missing repository');
  const id = randomUUID();
  h.store.repositories.set(id, { ...repository, id, projectId: second, name: 'Second' });
  h.intake.checkouts.addRepository(id, 'Second');
  const parts = [
    { projectId, title: 'Collect', text: 'Collect values', functionalAreas: [], after: [] },
    {
      projectId: second,
      title: 'Display',
      text: 'Show values',
      functionalAreas: [],
      after: [projectId],
    },
  ];
  const command = { ...base, parts };
  const creator = getWorkItemCreator();
  const create = creator.create.bind(creator);
  const start = vi.spyOn(getIntakeActions(), 'start');
  vi.spyOn(creator, 'create')
    .mockImplementationOnce(create)
    .mockImplementationOnce(async (...args) => {
      await create(...args);
      throw new Error('lost second reply');
    });
  await expect(service().create(command, EVERYONE)).rejects.toThrow('lost second reply');
  expect(start).not.toHaveBeenCalled();
  await expect(
    service().create({ ...command, parts: parts.slice(0, 1) }, EVERYONE),
  ).rejects.toMatchObject({
    code: 'OP_MISMATCH',
  });
  const put = vi.spyOn(getWorkItemOrders(), 'put');
  const [left, right] = await Promise.all([
    service().create(command, EVERYONE),
    service().create(command, EVERYONE),
  ]);
  expect(left.id).toBe(right.id);
  const links = await getFeatureLinkStore().ofProduct(customerId, productId, EVERYONE);
  expect(links).toHaveLength(2);
  expect(links.every((link) => link.requestId === left.id)).toBe(true);
  expect(put).toHaveBeenCalledWith(
    customerId,
    links.find((link) => link.projectId === second)?.workItemId,
    left.id,
    null,
    base.by,
    EVERYONE,
  );
  const inverse = await service().inverse(command, left.id, EVERYONE);
  const undo = { ...inverse, opId: randomUUID(), by: base.by.sub };
  const remove = vi
    .spyOn(getWorkItemOrders(), 'remove')
    .mockRejectedValueOnce(new Error('interrupted'));
  await expect(service().undo(undo, EVERYONE)).rejects.toThrow('interrupted');
  await service().undo(undo, EVERYONE);
  await service().undo(undo, EVERYONE);
  expect(remove).toHaveBeenCalledTimes(2);
  for (const link of links)
    expect((await getWorkItemReader().detail(customerId, link.workItemId, EVERYONE))?.status).toBe(
      'canceled',
    );
  expect(put.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0] ?? 0);
});

it('refuses an inverse after the area link changed', async () => {
  const command = await input();
  const item = await service().create(command, EVERYONE);
  const inverse = await service().inverse(command, item.id, EVERYONE);
  const link = await getFeatureLinkStore().getAreas(customerId, item.id);
  await service().move(
    {
      customerId,
      productId,
      projectId,
      workItemId: item.id,
      by: command.by.sub,
      baseVersion: link?.version ?? 0,
      areaIds: [],
      opId: randomUUID(),
    },
    EVERYONE,
  );
  await expect(
    service().undo({ ...inverse, opId: randomUUID(), by: command.by.sub }, EVERYONE),
  ).rejects.toMatchObject({ code: 'STALE' });
  expect((await getWorkItemReader().detail(customerId, item.id, EVERYONE))?.status).toBe('todo');
});

it('refuses undo after a change request is linked without cancelling intake', async () => {
  const command = await input();
  const item = await service().create(command, EVERYONE);
  const inverse = await service().inverse(command, item.id, EVERYONE);
  const cancel = vi.spyOn(getIntakeActions(), 'cancel');
  await getWorkItemStore().link(
    item.id,
    {
      changeRequestId: randomUUID(),
      repositoryId: TEST_IDS.repositoryId,
      covers: [],
      after: [],
      source: { feature: 'manual', id: null },
    },
    EVERYONE,
  );
  await expect(
    service().undo({ ...inverse, opId: randomUUID(), by: command.by.sub }, EVERYONE),
  ).rejects.toMatchObject({ code: 'STALE' });
  expect(cancel).not.toHaveBeenCalled();
});
