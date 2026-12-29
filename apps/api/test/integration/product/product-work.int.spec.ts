import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { z } from 'zod';
import { getToolset } from '../../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { PRODUCT_AREA_SYNC_DEPTH } from '../../../src/platform/core/domain/settings/product-subjects.js';
import { closeEditors, editorOf } from '../../_helpers/editor-session.js';
import { EVERYONE } from '../../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from '../_setup.js';

const { customerId, productId, projectId, clientId, repositoryId } = TEST_IDS;
const person = { 'x-test-user': 'auth0|ada' };
const write = () => ({ customerId, opId: randomUUID() });
let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(async () => {
  await closeEditors();
  resetAllPorts();
});
async function area(title: string) {
  return h.product.areas.create({ ...write(), productId, title, by: 'auth0|ada' });
}
function work(areaIds: string[]) {
  return {
    ...write(),
    projectId,
    areaIds,
    keepAttachmentIds: [],
    draft: {
      kind: 'request',
      status: 'todo',
      customerId,
      clientId,
      projectIds: [projectId],
      title: 'Build payments',
      description: 'One cohesive change',
      functionalAreas: [],
    },
  };
}
it('creates product work once with a normalized area set and permits Uncategorized without losing context', async () => {
  const a = await area('Payments'),
    b = await area('Receipts');
  const input = work([b.id, a.id, b.id]);
  const path = `/api/product/products/${productId}/work-items`;
  const first = await request(h.app).post(path).set(person).send(input);
  expect(first.status, JSON.stringify(first.body)).toBe(201);
  const id = z.uuid().parse(first.body.data.id);
  const replay = await request(h.app)
    .post(path)
    .set(person)
    .send({ ...input, areaIds: [a.id, b.id] });
  expect(replay.body.data).toEqual(first.body.data);
  const link = await h.product.links.getAreas(customerId, id);
  expect(link).toMatchObject({
    productId,
    projectId,
    areaIds: [a.id, b.id].toSorted((x, y) => x.localeCompare(y)),
    version: 2,
  });
  const edit = { ...write(), productId, projectId, areaIds: [], baseVersion: 2 };
  const removed = await request(h.app)
    .put(`/api/product/work-items/${id}/areas`)
    .set(person)
    .send(edit);
  expect(removed.status, JSON.stringify(removed.body)).toBe(200);
  expect(removed.body.data).toMatchObject({ areaIds: [], version: 3, productId, projectId });
  const stale = await request(h.app)
    .put(`/api/product/work-items/${id}/areas`)
    .set(person)
    .send({ ...edit, opId: randomUUID() });
  expect(stale.body.error.code).toBe('STALE');
});
it('rejects foreign product areas and execution contexts before creating work', async () => {
  const foreign = await h.product.areas.create({
    ...write(),
    productId: randomUUID(),
    title: 'Foreign',
    by: 'ada',
  });
  const path = `/api/product/products/${productId}/work-items`;
  const reply = await request(h.app)
    .post(path)
    .set(person)
    .send(work([foreign.id]));
  expect(reply.status, JSON.stringify(reply.body)).toBe(404);
  const badProject = await request(h.app)
    .post(path)
    .set(person)
    .send({ ...work([]), projectId: randomUUID() });
  expect(badProject.status).toBe(404);
  expect(h.product.memory.state.productWork.size).toBe(0);
});
it('retains the original area-set Undo across replay and refuses a subsequent conflicting edit', async () => {
  const a = await area('Payments'),
    b = await area('Refunds');
  const created = await request(h.app)
    .post(`/api/product/products/${productId}/work-items`)
    .set(person)
    .send(work([a.id]));
  const workItemId = z.uuid().parse(created.body.data.id);
  const tool = getToolset('product').tools.find((entry) => entry.name === 'work_item_areas_set');
  if (!tool?.act) throw new Error('Missing area-set act');
  const caller = {
    kind: 'person_via_model' as const,
    way: 'editor' as const,
    client: 'codex' as const,
    sub: 'auth0|ada',
    customerId,
  };
  const input = { ...write(), productId, projectId, workItemId, areaIds: [b.id], baseVersion: 2 };
  const result = await tool.act.perform(caller, input, EVERYONE);
  expect(result).toMatchObject({
    undo: { tool: 'work_item_areas_set', args: { areaIds: [a.id], baseVersion: 3 } },
  });
  await tool.act.perform(
    caller,
    { ...input, opId: randomUUID(), areaIds: [], baseVersion: 3 },
    EVERYONE,
  );
  expect(await tool.act.perform(caller, input, EVERYONE)).toEqual(result);
  const inverse = z
    .object({ undo: z.object({ args: z.record(z.string(), z.unknown()) }) })
    .parse(result).undo.args;
  await expect(
    tool.act.perform(caller, { ...inverse, opId: randomUUID() }, EVERYONE),
  ).rejects.toMatchObject({
    code: 'STALE',
  });
});
async function selectRepository() {
  h.product.mapOverrides.set(repositoryId, {
    status: 'ok',
    headSha: 'before',
    messages: [],
    areas: [],
  });
  const reply = await request(h.app)
    .put(`/api/product/products/${productId}/area-repositories`)
    .set(person)
    .send({ ...write(), repositoryIds: [repositoryId] });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
}
it('rejects invalid repository definitions at the HTTP edge without creating a pending area', async () => {
  await selectRepository();
  const input = {
    ...write(),
    title: 'Payments',
    newFunctionalArea: { repositoryId, purpose: 'Payments' },
  };
  for (const invalid of [
    { ...input, title: 'a'.repeat(121) },
    { ...input, newFunctionalArea: { ...input.newFunctionalArea, purpose: 'a'.repeat(501) } },
    { ...input, newFunctionalArea: { ...input.newFunctionalArea, functionalAreaId: 'Bad ID' } },
  ]) {
    const reply = await request(h.app)
      .post(`/api/product/products/${productId}/areas`)
      .set(person)
      .send(invalid);
    expect(reply.status, JSON.stringify(reply.body)).toBe(400);
  }
  expect(await h.product.areas.ofProduct(customerId, productId)).toEqual([]);
  expect(await h.product.synchronization.status(customerId, productId)).toEqual([]);
});
it('publishes one Payments root, replays it, permits a custom child and blocks stronger unresolved enforcement', async () => {
  await selectRepository();
  const path = `/api/product/products/${productId}/areas`;
  const input = {
    ...write(),
    title: 'Payments',
    newFunctionalArea: { repositoryId, purpose: 'Payment collection and refunds' },
  };
  const root = await request(h.app).post(path).set(person).send(input);
  expect(root.status, JSON.stringify(root.body)).toBe(201);
  expect((await request(h.app).post(path).set(person).send(input)).body.data).toEqual(
    root.body.data,
  );
  expect(h.product.publication.calls).toHaveLength(1);
  expect(await h.product.mappings.list({ customerId, productId })).toMatchObject([
    { areaId: root.body.data.id, repositoryId, functionalAreaId: 'payments' },
  ]);
  const child = await request(h.app)
    .post(path)
    .set(person)
    .send({ ...write(), title: 'Receipts', parentId: root.body.data.id });
  expect(child.status, JSON.stringify(child.body)).toBe(201);
  expect(h.product.publication.calls).toHaveLength(1);
  await expect(
    h.settings.set(PRODUCT_AREA_SYNC_DEPTH.key, { level: 'customer', id: customerId }, 2, 'ada'),
  ).rejects.toMatchObject({ code: 'invalid_value' });
  const refused = await request(h.app)
    .put(`/api/settings/${PRODUCT_AREA_SYNC_DEPTH.key}`)
    .set(person)
    .send({ scope: { level: 'customer', id: customerId }, value: 2 });
  expect(refused.status, JSON.stringify(refused.body)).toBe(422);
  expect(refused.body.error.details.context.preview).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        productId,
        gaps: [expect.objectContaining({ areaId: child.body.data.id })],
      }),
    ]),
  );
  const aligned = await request(h.app)
    .put(`/api/product/areas/${String(child.body.data.id)}/alignment`)
    .set(person)
    .send({
      ...write(),
      baseVersion: 1,
      newFunctionalArea: { repositoryId, purpose: 'Payment receipts' },
    });
  expect(aligned.status, JSON.stringify(aligned.body)).toBe(200);
  expect(aligned.body.data.id).toBe(child.body.data.id);
  await h.settings.set(
    PRODUCT_AREA_SYNC_DEPTH.key,
    { level: 'customer', id: customerId },
    2,
    'ada',
  );
  expect(h.product.publication.calls).toHaveLength(2);
  const unmapped = await request(h.app)
    .post(path)
    .set(person)
    .send({ ...write(), title: 'Another child', parentId: root.body.data.id });
  expect(unmapped.body.error.code).toBe('SYNC_CONFLICT');
});
it('shows pending publication and recovers through the original operation without another area', async () => {
  await selectRepository();
  h.product.publication.pending = true;
  const path = `/api/product/products/${productId}/areas`;
  const input = {
    ...write(),
    title: 'Payments',
    newFunctionalArea: { repositoryId, purpose: 'Payment collection' },
  };
  const pending = await request(h.app).post(path).set(person).send(input);
  expect(pending.body.error.code).toBe('SYNC_PENDING');
  const status = await request(h.app)
    .get(`/api/product/products/${productId}/area-sync`)
    .set(person)
    .query({ customerId });
  expect(status.body.data).toMatchObject([{ status: 'pending' }]);
  expect(await h.product.mappings.list({ customerId, productId })).toEqual([]);
  h.product.publication.pending = false;
  const hidden = await request(h.app)
    .post(`/api/product/products/${randomUUID()}/area-sync/retry`)
    .set(person)
    .send({ customerId, opId: input.opId });
  expect(hidden.status).toBe(404);
  const retried = await request(h.app)
    .post(`/api/product/products/${productId}/area-sync/retry`)
    .set(person)
    .send({ customerId, opId: input.opId });
  expect(retried.status, JSON.stringify(retried.body)).toBe(200);
  expect(await h.product.areas.ofProduct(customerId, productId)).toHaveLength(1);
});

it('lets a session see an area sync that failed and run it again', async () => {
  await selectRepository();
  h.product.publication.pending = true;
  const input = {
    ...write(),
    title: 'Payments',
    newFunctionalArea: { repositoryId, purpose: 'Payment collection' },
  };
  await request(h.app).post(`/api/product/products/${productId}/areas`).set(person).send(input);
  const editor = await editorOf(h, 'auth0|ada', { customerId, productId });
  expect(await editor.ok('area_sync_status', {})).toMatchObject([{ status: 'pending' }]);
  h.product.publication.pending = false;
  await editor.ok('area_sync_retry', { opId: input.opId });
  expect(await h.product.areas.ofProduct(customerId, productId)).toHaveLength(1);
});

it('offers scoped existing area paths and descriptions to the shared draft assistant', async () => {
  const root = await area('Payments');
  const child = await h.product.areas.create({
    ...write(),
    productId,
    parentId: root.id,
    title: 'Refunds',
    by: 'ada',
  });
  await h.product.descriptions.write({
    ...write(),
    subject: { kind: 'area', id: child.id },
    body: 'Customer refunds',
    baseRevision: 0,
    source: 'person',
    sourceNoteIds: [],
    by: 'ada',
  });
  const response = await request(h.app)
    .get(`/api/product/products/${productId}/work-area-options`)
    .set(person)
    .query({ customerId });
  expect(response.status).toBe(200);
  expect(response.body.data.areas).toContainEqual({
    id: child.id,
    path: ['Payments', 'Refunds'],
    description: 'Customer refunds',
  });
  const missing = await request(h.app)
    .get(`/api/product/products/${randomUUID()}/work-area-options`)
    .set(person)
    .query({ customerId });
  expect(missing.status).toBe(404);
});
