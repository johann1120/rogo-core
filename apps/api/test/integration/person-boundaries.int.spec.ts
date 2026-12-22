import { randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { getApprovalService } from '../../src/platform/core/agent-approvals/ApprovalService.js';
import {
  RecipientAccess,
  ROOM_REFUSED,
  RoomDelivery,
} from '../../src/shared/infrastructure/events/realtime/room-access.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);
const { clientId, customerId, projectId, productId } = TEST_IDS;
const auth = { 'x-test-user': 'reader' };
const socket = { data: { user: { sub: 'reader' } } } as unknown as Socket;
const rooms = new RecipientAccess();
const mayReceive = (member: Socket, room: string) => rooms.mayReceive(member, room);
async function setup() {
  const people = new FakePeopleStore();
  const h = buildTestApp(people);
  const person = await people.create({
    name: 'Reader',
    identities: [{ provider: 'auth0', subject: 'reader' }],
  });
  await people.bootstrap(['operator']);
  const local = await seedChangeRequest(h, { title: 'Visible request' });
  const project = h.store.projects.get(projectId);
  const repo = h.store.repositories.get(TEST_IDS.repositoryId);
  if (!project || !repo) throw new Error('missing fixture');
  const sibling = randomUUID();
  const otherRepo = randomUUID();
  h.store.projects.set(sibling, { ...project, id: sibling, name: 'Private project' });
  h.store.repositories.set(otherRepo, {
    ...repo,
    id: otherRepo,
    name: 'Private repository',
    projectId: sibling,
  });
  h.intake.checkouts.addRepository(otherRepo, 'private-repository');
  const other = await seedChangeRequest(h, { repositoryId: otherRepo, title: 'Private change' });
  return { h, person, people, local, other, sibling };
}
it('checks every project on a write and does not persist a refused work item', async () => {
  const { h, person, people, sibling } = await setup();
  const bug = {
    kind: 'bug',
    clientId,
    customerId,
    title: 'Broken',
    description: 'Failed',
    expected: 'Works',
  };
  const create = (projectIds: string[]) =>
    request(h.app)
      .post('/api/work-items')
      .set(auth)
      .send({ ...bug, projectIds });
  const view = await people.give(person.id, 'viewer', { kind: 'project', id: projectId });
  await create([projectId]).expect(403);
  await people.remove(view.id);
  await people.give(person.id, 'requester', { kind: 'project', id: projectId });
  await create([projectId, sibling]).expect(404);
  await create([sibling]).expect(404);
  const saved = await create([projectId]).expect(201);
  expect(saved.body.data).toMatchObject({
    number: 1,
    createdBy: { kind: 'person', name: 'reader' },
  });
  await request(h.app).get('/api/clients').set(auth).expect(403);
});
it('filters requests and product choices and stops the same socket and REST reader after revocation', async () => {
  const { h, person, people, local, other } = await setup();
  const grant = await people.give(person.id, 'viewer', { kind: 'project', id: projectId });
  const read = (id: string) =>
    request(h.app)
      .get('/api/change-requests/' + id)
      .set(auth);
  const lookup = vi.spyOn(people, 'grantsFor');
  await read(local.id).expect(200);
  expect(lookup).toHaveBeenCalledTimes(1);
  await read(other.id).expect(404);
  await read(randomUUID()).expect(404);
  const list = await request(h.app).get('/api/change-requests').set(auth).expect(200);
  expect(list.body.data).toMatchObject([{ id: local.id }]);
  for (const path of [
    'tenants',
    'product/destinations',
    'product/tree',
    'in-flight',
    'work-items/choices',
  ]) {
    const scope = path === 'product/tree' ? { customerId, productId } : { customerId };
    const res = await request(h.app)
      .get(`/api/${path}`)
      .query(path === 'tenants' ? {} : scope)
      .set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('Private');
  }
  expect(await mayReceive(socket, 'cr:' + local.id)).toBe(true);
  expect(await mayReceive(socket, 'cr:' + other.id)).toBe(false);
  expect(await mayReceive(socket, 'in-flight:' + customerId)).toBe(false);
  await people.remove(grant.id);
  expect(await mayReceive(socket, 'cr:' + local.id)).toBe(false);
  await read(local.id).expect(404);
  lookup.mockRejectedValueOnce(new Error('offline'));
  await read(local.id).expect(503);
});
it('requires the requested command permission before any approval claim, including next actions', async () => {
  const { h, person, people, local } = await setup();
  await people.give(person.id, 'viewer', { kind: 'product', id: productId });
  const { request: pending } = await getApprovalService().request({
    subject: { kind: 'change_request', id: local.id },
    tool: 'resume_cr',
    args: { changeRequestId: local.id },
    facts: {},
    reason: 'Resume',
    requestedBy: 'operator',
  });
  const claim = vi.spyOn(h.approvals, 'claim');
  await request(h.app)
    .post('/api/agent-approvals/' + pending.id + '/approve')
    .set(auth)
    .send({})
    .expect(403);
  await request(h.app)
    .post('/api/next-actions/act')
    .set(auth)
    .send({ subject: { type: 'approval', id: pending.id, version: '1' }, kind: 'approve' })
    .expect(403);
  expect(claim).not.toHaveBeenCalled();
  expect(await getApprovalService().get(pending.id)).toMatchObject({ status: 'pending' });
});

async function hierarchy() {
  const ctx = await setup();
  const { h, local, other } = ctx;
  const { customers, products, projects, repositories } = h.store;
  const customer = customers.get(customerId);
  const product = products.get(productId);
  const project = projects.get(projectId);
  const repo = repositories.get(TEST_IDS.repositoryId);
  if (!customer || !product || !project || !repo) throw new Error('missing fixture');
  const foreign = randomUUID();
  customers.set(foreign, { ...customer, id: foreign, name: 'Remote customer' });
  const requests = [local, other];
  const projectIds: string[] = [projectId, ctx.sibling];
  for (const [owner, name] of [
    [customerId, 'Second'],
    [foreign, 'Remote'],
  ] as const) {
    const productKey = randomUUID();
    const projectKey = randomUUID();
    projectIds.push(projectKey);
    const repositoryId = randomUUID();
    products.set(productKey, {
      ...product,
      id: productKey,
      name: name + ' product',
      customerId: owner,
    });
    projects.set(projectKey, {
      ...project,
      id: projectKey,
      name: name + ' project',
      productId: productKey,
    });
    repositories.set(repositoryId, {
      ...repo,
      id: repositoryId,
      name: name + ' repo',
      projectId: projectKey,
    });
    requests.push(await seedChangeRequest(h, { repositoryId, title: name + ' request' }));
  }
  return { ...ctx, requests, projectIds };
}

it.each([
  ['client', clientId, 4],
  ['customer', customerId, 3],
  ['product', productId, 2],
  ['project', projectId, 1],
] as const)('restricts lists, switcher, single requests and editor tools at %s', async (kind, id, count) => {
  const { h, requests, people, person, projectIds } = await hierarchy();
  await people.give(person.id, 'viewer', { kind, id });
  const list = await request(h.app).get('/api/change-requests').set(auth).expect(200);
  expect(
    (list.body.data as { id: string }[])
      .map((row) => row.id)
      .toSorted((a, b) => a.localeCompare(b)),
  ).toEqual(
    requests
      .slice(0, count)
      .map((row) => row.id)
      .toSorted((a, b) => a.localeCompare(b)),
  );
  const tree = await request(h.app).get('/api/tenants').set(auth).expect(200);
  const choices = JSON.stringify(tree.body);
  for (const [index, label] of projectIds.entries()) {
    expect(choices.includes(label), label).toBe(index < count);
  }
  expect(choices.includes('Test Customer')).toBe(count >= 3);
  expect(choices.includes('Test Product')).toBe(count >= 2);
  expect(choices.includes('Remote customer')).toBe(count === 4);
  for (const [index, row] of requests.entries()) {
    const allowed = index < count;
    await request(h.app)
      .get('/api/change-requests/' + row.id)
      .set(auth)
      .expect(allowed ? 200 : 404);
    const decision = await getConversationAccess().canCallTool(
      { kind: 'person', sub: 'reader', personId: person.id },
      null,
      { toolset: 'rogo-cr', tool: 'explain_cr' },
      { changeRequestId: row.id },
    );
    expect(decision).toMatchObject(allowed ? { ok: true } : { ok: false, code: 'NOT_FOUND' });
  }
});

it('rechecks membership before emitting the next event to an already joined socket', async () => {
  const { local, people, person } = await setup();
  const grant = await people.give(person.id, 'viewer', { kind: 'project', id: projectId });
  const room = 'cr:' + local.id;
  const member = { data: socket.data, rooms: new Set([room]), emit: vi.fn(), leave: vi.fn() };
  const io = {
    sockets: {
      adapter: { rooms: new Map([[room, new Set(['reader'])]]) },
      sockets: new Map([['reader', member]]),
    },
  };
  const delivery = new RoomDelivery(io as unknown as Server, rooms);
  delivery.emit(room, 'updated', 'first');
  await vi.waitFor(() => {
    expect(member.emit).toHaveBeenCalledWith('updated', 'first');
  });
  await people.remove(grant.id);
  delivery.emit(room, 'updated', 'private');
  await vi.waitFor(() => {
    expect(member.leave).toHaveBeenCalledWith(room);
  });
  expect(member.emit).toHaveBeenCalledTimes(2);
  expect(member.emit).toHaveBeenLastCalledWith(ROOM_REFUSED, {
    room,
    kind: 'cr',
    reason: 'denied',
  });
  expect(member.emit).not.toHaveBeenCalledWith('updated', 'private');
});
it('checks the project and its parent on product work in the API and editor', async () => {
  const { h, person, people, sibling } = await setup();
  await people.give(person.id, 'requester', { kind: 'project', id: projectId });
  const input = {
    customerId,
    opId: randomUUID(),
    projectId,
    areaIds: [],
    keepAttachmentIds: [],
    draft: {
      kind: 'request',
      status: 'todo',
      customerId,
      clientId,
      projectIds: [projectId],
      title: 'Own request',
      description: 'Local',
      functionalAreas: [],
    },
  };
  const create = (parent: string, selected: string) =>
    request(h.app)
      .post('/api/product/products/' + parent + '/work-items')
      .set(auth)
      .send({ ...input, projectId: selected });
  const tool = (parent: string, selected: string) =>
    getConversationAccess().canCallTool(
      { kind: 'person', sub: 'reader', personId: person.id },
      null,
      { toolset: 'product', tool: 'product_work_create' },
      { ...input, productId: parent, projectId: selected },
    );
  const foreign = randomUUID();
  await create(foreign, projectId).expect(404);
  await create(productId, sibling).expect(404);
  expect(h.product.memory.state.productWork.size).toBe(0);
  expect(await tool(foreign, projectId)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  expect(await tool(productId, sibling)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  expect(await tool(productId, projectId)).toMatchObject({ ok: true });
  const created = await create(productId, projectId);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  expect(h.product.memory.state.productWork.size).toBe(1);
});
it('does not let an engineer use an editor approval to change area management', async () => {
  const { people, person, local } = await setup();
  const grant = await people.give(person.id, 'engineer', { kind: 'project', id: projectId });
  const { request: pending } = await getApprovalService().request({
    subject: { kind: 'change_request', id: local.id },
    tool: 'set_areas',
    args: { changeRequestId: local.id },
    facts: {},
    reason: 'Change areas',
    requestedBy: 'operator',
  });
  const decide = () =>
    getConversationAccess().canCallTool(
      { kind: 'person', sub: 'reader', personId: person.id },
      null,
      { toolset: 'rogo-cr', tool: 'act' },
      { subject: { type: 'approval', id: pending.id, version: '1' }, kind: 'approve' },
    );
  expect(await decide()).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  const owner = await people.give(person.id, 'product_owner', { kind: 'product', id: productId });
  expect(await decide()).toMatchObject({ ok: true });
  await people.remove(owner.id);
  expect(await decide()).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  await people.remove(grant.id);
  expect(await getApprovalService().get(pending.id)).toMatchObject({ status: 'pending' });
});
