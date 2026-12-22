import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { getToolset } from '../../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { getSubjectCustomers } from '../../../src/platform/core/ports/SubjectCustomers.port.js';
import { productAskStarts } from '../../../src/product/core/assist-starts/subjects.js';
import { getAreaStore } from '../../../src/product/core/ports/AreaStore.port.js';
import { getDescriptionStore } from '../../../src/product/core/ports/DescriptionStore.port.js';
import { EVERYONE } from '../../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from '../_setup.js';

let h: TestHarness;
const { customerId, productId, projectId } = TEST_IDS;
const person = { 'x-test-user': 'auth0|ada' };
beforeEach(() => {
  h = buildTestApp();
});
afterEach(resetAllPorts);
it('captures one idea and document across concurrent retry and refuses changed capture text', async () => {
  const input = {
    as: 'idea',
    customerId,
    projectId,
    title: 'A thought',
    body: 'Keep all of this context',
    fileIds: [],
    opId: randomUUID(),
  };
  const [a, b] = await Promise.all([
    request(h.app).post('/api/product/capture').set(person).send(input),
    request(h.app).post('/api/product/capture').set(person).send(input),
  ]);
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  expect(b.body).toEqual(a.body);
  const subject = { kind: 'idea' as const, id: a.body.data.id as string };
  expect(await getDescriptionStore().get(customerId, subject)).toMatchObject({
    body: input.body,
    revision: 1,
  });
  expect(await getDescriptionStore().revisions(customerId, subject)).toHaveLength(1);
  const changed = await request(h.app)
    .post('/api/product/capture')
    .set(person)
    .send({ ...input, body: 'Different' });
  expect(changed.status).toBe(409);
  expect(changed.body.error.code).toBe('OP_MISMATCH');
});
it('adds a note to the current subject and keeps other-customer captures out', async () => {
  const input = {
    as: 'note',
    customerId,
    subject: { kind: 'project', id: projectId },
    body: 'What we heard',
    fileIds: [],
    opId: randomUUID(),
  };
  expect((await request(h.app).post('/api/product/capture').set(person).send(input)).status).toBe(
    201,
  );
  expect(
    await h.product.notes.list(customerId, input.subject as { kind: 'project'; id: string }),
  ).toHaveLength(1);
  expect(
    (
      await request(h.app)
        .post('/api/product/capture')
        .set(person)
        .send({ ...input, customerId: randomUUID(), opId: randomUUID() })
    ).status,
  ).toBe(404);
});
it('registers each Product subject and destination without changing work/next-action argument bindings', async () => {
  const feature = await h.product.features.create({
    customerId,
    productId,
    projectId,
    title: 'Feature',
    opId: randomUUID(),
    by: 'ada',
  });
  const area = await getAreaStore().create({
    customerId,
    productId,
    title: 'Payments',
    opId: randomUUID(),
    by: 'ada',
  });
  const subjects = getSubjectCustomers();
  for (const [name, id] of [
    ['productId', productId],
    ['projectId', projectId],
    ['areaId', area.id],
    ['toAreaId', area.id],
  ] as const)
    expect(await subjects.of(name, id)).toBe(customerId);
  expect(await subjects.of('featureId', feature.id)).toBe(customerId);
  expect(await subjects.of('featureId', randomUUID())).toBeNull();
  expect(await subjects.of('id', feature.id)).toBeNull();
  expect(subjects.resolves('subject')).toBe(true);
  const idea = await h.product.ideas.create({
    customerId,
    productId,
    projectId,
    title: 'Idea',
    opId: randomUUID(),
    by: 'ada',
  });
  const ids = new Map([
    ['area', area.id],
    ['feature', feature.id],
    ['project', projectId],
    ['product', productId],
    ['idea', idea.id],
  ]);
  for (const start of productAskStarts()) {
    const id = ids.get(start.kind);
    if (id === undefined) throw new Error(`Missing fixture for ${start.kind}`);
    expect(await start.customerOf({ kind: start.kind, subjectId: id }, 'ada', EVERYONE)).toBe(
      customerId,
    );
    expect(await start.subjectOf(id, EVERYONE)).toMatchObject({
      title: expect.stringContaining('Ask about'),
    });
    expect(await start.codeOf(id, randomUUID(), EVERYONE)).toEqual([]);
  }
});
it('replays a description act with its original Undo after an intervening edit', async () => {
  const caller = {
    kind: 'person_via_model' as const,
    way: 'editor' as const,
    client: 'codex' as const,
    sub: 'auth0|ada',
    customerId,
  };
  const tool = getToolset('product').tools.find((row) => row.name === 'description_edit');
  if (!tool?.act) throw new Error('missing tool');
  const input = {
    customerId,
    opId: randomUUID(),
    subjectKind: 'product',
    productId,
    baseRevision: 0,
    body: 'First text',
    sourceNoteIds: [],
  };
  const result = await tool.act.perform(caller, input, EVERYONE);
  await tool.act.perform(
    caller,
    {
      ...input,
      opId: randomUUID(),
      baseRevision: 1,
      body: 'Later text',
    },
    EVERYONE,
  );
  expect(await tool.act.perform(caller, input, EVERYONE)).toEqual(result);
  expect(result).toMatchObject({
    undo: { tool: 'description_edit', args: { baseRevision: 1, body: '' } },
    preview: { before: '', after: 'First text' },
  });
});
