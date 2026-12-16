import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);
const operator = { 'x-test-user': 'auth0|operator' };
const subject = 'auth0|reader';
const reader = { 'x-test-user': subject };
const body = { name: 'Person', identities: [{ provider: 'auth0', subject }] };
const place = { kind: 'project', id: TEST_IDS.projectId } as const;
async function setup() {
  const people = new FakePeopleStore();
  await people.bootstrap(['auth0|operator']);
  const h = buildTestApp(people);
  const http = request(h.app);
  const add = await http.post('/api/people').set(operator).send(body).expect(201);
  const { id } = add.body.data as { id: string };
  expect(add.body.data).toEqual({ id, name: body.name });
  return { people, h, http, id, grants: `/api/people/${id}/grants` };
}

it('grants and removes a project role with opaque audit records and immediate effect', async () => {
  const { people, h, http, id, grants } = await setup();
  const admin = await people.byIdentity('auth0', 'auth0|operator');
  await http.get('/api/tenants').set(reader).expect(403);
  const input = { role: 'requester', place };
  const created = await http.post(grants).set(operator).send(input).expect(201);
  const grantId = created.body.data.id as string;
  expect(created.body.data).toEqual({ ...input, id: grantId, personId: id });
  await http.get('/api/tenants').set(reader).expect(200);
  await http.post(grants).set(operator).send(input).expect(409);
  await http
    .delete('/api/people/grants/' + grantId)
    .set(operator)
    .expect(204);
  await http
    .delete('/api/people/grants/' + grantId)
    .set(operator)
    .expect(404);
  await http.get('/api/tenants').set(reader).expect(403);
  for (const type of ['grant.given', 'grant.removed'] as const) {
    expect(h.audit.ofType(type)).toEqual([
      {
        type,
        subject: {},
        payload: {
          by: admin?.id,
          grantId,
          role: 'requester',
          personId: id,
          placeKind: 'project',
          placeId: place.id,
        },
      },
    ]);
  }
  expect(h.audit.ofType('access.refused')).toHaveLength(2);
  expect(JSON.stringify(h.audit.events)).not.toContain('auth0|');
});
it.each([
  'viewer',
  'requester',
  'product_owner',
  'engineer',
] as const)('prevents %s administering people, including malformed requests', async (role) => {
  const { people, http, h, id, grants } = await setup();
  const existing = await people.give(id, role, place);
  const remove = vi.spyOn(people, 'remove');
  const create = vi.spyOn(people, 'create');
  const give = vi.spyOn(people, 'give');
  await http
    .post('/api/people?ignored=canary')
    .set(reader)
    .send({ name: 'secret-body' })
    .expect(403);
  await http
    .post(grants)
    .set(reader)
    .send({ role: 'super_admin', place: { kind: 'everything' } })
    .expect(403);
  await http
    .delete('/api/people/grants/' + existing.id)
    .set(reader)
    .expect(403);
  expect(remove).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(give).not.toHaveBeenCalled();
  const refused = h.audit.ofType('access.refused');
  expect(refused).toHaveLength(3);
  for (const event of refused)
    expect(event.payload).toEqual({ status: 403, personId: id, permission: 'rogo.admin' });
});
it('rejects duplicate identities, invalid role and place pairs, and unknown people', async () => {
  const { http, grants } = await setup();
  await http.post('/api/people').set(operator).send(body).expect(409);
  for (const role of ['admin', 'super_admin', 'unknown'])
    await http.post(grants).set(operator).send({ role, place }).expect(400);
  await http
    .post(grants)
    .set(operator)
    .send({ role: 'viewer', place: { kind: 'everything' } })
    .expect(400);
  await http
    .post('/api/people/' + randomUUID() + '/grants')
    .set(operator)
    .send({ role: 'viewer', place })
    .expect(404);
  await http
    .post('/api/people')
    .set({ 'x-test-user': 'chat-bot-client@clients' })
    .send(body)
    .expect(403);
});
it('rejects caller-supplied identity and grant metadata before storing anything', async () => {
  const { http, people, grants, id } = await setup();
  const create = vi.spyOn(people, 'create');
  await http
    .post('/api/people')
    .set(operator)
    .send({ ...body, id: randomUUID() })
    .expect(400);
  await http
    .post(grants)
    .set(operator)
    .send({ role: 'viewer', place, personId: randomUUID() })
    .expect(400);
  await http
    .post(grants)
    .set(operator)
    .send({ role: 'viewer', place: { ...place, customerId: TEST_IDS.customerId } })
    .expect(400);
  expect(create).not.toHaveBeenCalled();
  expect(await people.grantsFor(id)).toEqual([]);
});
it('does not bootstrap a future operator through a permissive stack', async () => {
  const h = buildTestApp();
  await request(h.app).post('/api/people').set(operator).send(body).expect(403);
});
