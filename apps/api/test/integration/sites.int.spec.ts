import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, expect, it } from 'vitest';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { getSiteStore } from '../../src/organization/core/ports/SiteStore.port.js';
import { getAreaSynchronizationService } from '../../src/product/core/areas/AreaSynchronizationService.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);
const operator = { 'x-test-user': 'auth0|operator' };
const certificate = (randomUUID() + randomUUID()).replaceAll('-', '');
const body = {
  customerId: TEST_IDS.customerId,
  name: 'Acme',
  link: 'https://acme.example.com',
  accessTeam: 'acme',
  accessAudience: 'aud-1',
  certificate,
};

it('adds and removes a site for a stored operator, with an audit record of each', async () => {
  const people = new FakePeopleStore();
  await people.bootstrap(['auth0|operator']);
  const h = buildTestApp(people);
  const admin = await people.byIdentity('auth0', 'auth0|operator');
  const http = request(h.app);
  const added = await http.post('/api/sites').set(operator).send(body).expect(201);
  const id = added.body.data.id as string;
  expect(added.body.data).toEqual({ ...body, id });
  expect(await getSiteStore().byCertificate(certificate)).toMatchObject({ id });
  expect(await getAreaSynchronizationService().depth(TEST_IDS.customerId)).toBe(0);
  await http.post('/api/sites').set(operator).send(body).expect(409);
  await http
    .post('/api/sites')
    .set(operator)
    .send({ ...body, link: 'http://acme.example.com' })
    .expect(400);
  await http.delete(`/api/sites/${id}`).set(operator).expect(204);
  await http.delete(`/api/sites/${id}`).set(operator).expect(404);
  expect(await getSiteStore().byId(id)).toBeNull();
  const payload = { by: admin?.id, siteId: id, customerId: TEST_IDS.customerId };
  expect(h.audit.ofType('site.added')).toEqual([{ type: 'site.added', subject: {}, payload }]);
  expect(h.audit.ofType('site.removed')).toEqual([{ type: 'site.removed', subject: {}, payload }]);
});

it('refuses site management to a person without the operator role and on everyone grants', async () => {
  const people = new FakePeopleStore();
  await people.bootstrap(['auth0|operator']);
  const reader = await people.create({
    name: 'Reader',
    identities: [{ provider: 'auth0', subject: 'auth0|reader' }],
  });
  await people.give(reader.id, 'engineer', { kind: 'customer', id: TEST_IDS.customerId });
  const stored = buildTestApp(people);
  await request(stored.app)
    .post('/api/sites')
    .set({ 'x-test-user': 'auth0|reader' })
    .send(body)
    .expect(403);
  expect(await getSiteStore().byCertificate(certificate)).toBeNull();
  resetAllPorts();
  const everyone = buildTestApp();
  await request(everyone.app).post('/api/sites').set(operator).send(body).expect(403);
  await request(everyone.app).delete(`/api/sites/${randomUUID()}`).set(operator).expect(403);
  expect(await getSiteStore().byCertificate(certificate)).toBeNull();
});
