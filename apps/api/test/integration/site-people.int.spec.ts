import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getGrants } from '../../src/organization/core/ports/Grants.port.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import { siteFixture } from '../_helpers/site.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);
const operator = { 'x-test-user': 'auth0|operator' };
const { customerId, projectId } = TEST_IDS;
const invite = {
  email: 'Ada@Example.com',
  name: 'Ada',
  role: 'requester',
  place: { kind: 'product', id: TEST_IDS.productId },
};

async function setup() {
  const f = await siteFixture();
  const http = request(f.h.app);
  const invites = `/api/sites/${f.site.id}/people`;
  return { ...f, http, invites };
}

describe('inviting a person to a site', () => {
  it('enrols the person, gives the role, adds the email to the allow-list and returns the link', async () => {
    const f = await setup();
    const reply = await f.http.post(f.invites).set(operator).send(invite).expect(201);
    const { personId, grantId } = reply.body.data as { personId: string; grantId: string };
    expect(reply.body.data).toEqual({ personId, grantId, link: 'https://acme.example.com' });
    expect(f.h.allowList.list(f.site)).toEqual(['ada@example.com']);
    expect(await f.people.byIdentity('cloudflare', 'ADA@example.com')).toMatchObject({
      id: personId,
      name: 'Ada',
    });
    const view = await getGrants().read(siteSubject(f.site.id, personId));
    expect(view.placesWith('work.edit')).toEqual([{ kind: 'product', id: TEST_IDS.productId }]);
    const again = await f.http.post(f.invites).set(operator).send(invite).expect(200);
    expect(again.body.data).toEqual(reply.body.data);
    expect(await f.people.grantsFor(personId)).toHaveLength(1);
    expect(f.h.audit.ofType('grant.given')).toHaveLength(1);
    expect(JSON.stringify(f.h.audit.events)).not.toContain('ada@');
  });

  it('resumes after a Cloudflare timeout, before or after the allow-list changed', async () => {
    const f = await setup();
    f.h.allowList.failNext('add', 'UNAVAILABLE');
    const first = await f.http.post(f.invites).set(operator).send(invite).expect(503);
    expect(first.body.error).toMatchObject({ code: 'ALLOW_LIST_UNAVAILABLE', retriable: true });
    expect(await f.people.byIdentity('cloudflare', 'ada@example.com')).toBeNull();
    expect(f.h.allowList.list(f.site)).toEqual([]);
    f.h.allowList.failNext('add', 'UNAVAILABLE', true);
    await f.http.post(f.invites).set(operator).send(invite).expect(503);
    expect(f.h.allowList.list(f.site)).toEqual(['ada@example.com']);
    expect(await f.people.byIdentity('cloudflare', 'ada@example.com')).toBeNull();
    const done = await f.http.post(f.invites).set(operator).send(invite).expect(201);
    expect(f.h.allowList.list(f.site)).toEqual(['ada@example.com']);
    const { personId } = (done.body as { data: { personId: string } }).data;
    expect(await f.people.grantsFor(personId)).toHaveLength(1);
  });

  it('changes neither Core nor the allow-list when a call is refused', async () => {
    const f = await setup();
    f.h.allowList.failNext('add', 'REFUSED');
    const refused = await f.http.post(f.invites).set(operator).send(invite).expect(502);
    expect(refused.body.error.code).toBe('ALLOW_LIST_REFUSED');
    const engineer = await f.people.create({
      name: 'Engineer',
      identities: [{ provider: 'auth0', subject: 'auth0|engineer' }],
    });
    await f.people.give(engineer.id, 'engineer', { kind: 'customer', id: customerId });
    await f.http.post(f.invites).set({ 'x-test-user': 'auth0|engineer' }).send(invite).expect(403);
    for (const bad of [
      { ...invite, place: { kind: 'project', id: projectId } },
      { ...invite, place: { kind: 'product', id: f.other.productId } },
      { ...invite, place: { kind: 'customer', id: f.other.customerId } },
      { ...invite, place: { kind: 'project', id: randomUUID() } },
    ]) {
      await f.http.post(f.invites).set(operator).send(bad).expect(400);
    }
    for (const bad of [
      { ...invite, role: 'engineer' },
      { ...invite, role: 'super_admin', place: { kind: 'everything' } },
      { ...invite, place: { kind: 'client', id: TEST_IDS.clientId } },
      { ...invite, email: 'not an email' },
    ]) {
      await f.http.post(f.invites).set(operator).send(bad).expect(400);
    }
    await f.http.post(`/api/sites/${randomUUID()}/people`).set(operator).send(invite).expect(404);
    expect(await f.people.byIdentity('cloudflare', 'ada@example.com')).toBeNull();
    expect(f.h.allowList.list(f.site)).toEqual([]);
    expect(f.h.allowList.list(f.other.site)).toEqual([]);
  });

  it('is refused on everyone grants', async () => {
    const h = buildTestApp();
    const site = `/api/sites/${randomUUID()}/people`;
    await request(h.app).post(site).set(operator).send(invite).expect(403);
    await request(h.app).delete(`${site}/${randomUUID()}`).set(operator).expect(403);
    await request(h.app)
      .put(`${site}/${randomUUID()}/email`)
      .set(operator)
      .send({ email: 'a@b.io' })
      .expect(403);
  });
});

describe('removing a person from a site', () => {
  it('takes the grants at the site’s customer, the allow-list entry and the sessions', async () => {
    const f = await setup();
    const { body } = await f.http.post(f.invites).set(operator).send(invite).expect(201);
    const personId = body.data.personId as string;
    await f.people.give(personId, 'viewer', { kind: 'customer', id: f.other.customerId });
    await f.h.allowList.add(f.other.site, 'ada@example.com');
    const one = `${f.invites}/${personId}`;
    f.h.allowList.failNext('remove', 'REFUSED');
    await f.http.delete(one).set(operator).expect(502);
    expect(await f.people.grantsFor(personId)).toHaveLength(2);
    expect(f.h.allowList.list(f.site)).toEqual(['ada@example.com']);
    f.h.allowList.failNext('revokeSessions', 'UNAVAILABLE');
    await f.http.delete(one).set(operator).expect(503);
    expect(f.h.allowList.revoked).toEqual([]);
    await f.http.delete(one).set(operator).expect(204);
    expect(f.h.allowList.list(f.site)).toEqual([]);
    expect(f.h.allowList.revoked).toEqual([{ audience: 'aud-acme', email: 'ada@example.com' }]);
    expect(await f.people.grantsFor(personId)).toMatchObject([
      { role: 'viewer', place: { kind: 'customer', id: f.other.customerId } },
    ]);
    expect(f.h.allowList.list(f.other.site)).toEqual(['ada@example.com']);
    const view = await getGrants().read(siteSubject(f.site.id, personId));
    expect(view.placesWith('work.view')).toEqual([]);
    expect(f.h.audit.ofType('grant.removed')).toHaveLength(1);
    await f.http.delete(`${f.invites}/${randomUUID()}`).set(operator).expect(404);
  });
});

describe('changing a person’s email', () => {
  it('moves the identity and every site’s allow-list entry in one go, and resumes', async () => {
    const f = await setup();
    const { body } = await f.http.post(f.invites).set(operator).send(invite).expect(201);
    const personId = body.data.personId as string;
    await f.http
      .post(`/api/sites/${f.other.site.id}/people`)
      .set(operator)
      .send({ ...invite, place: { kind: 'product', id: f.other.productId } })
      .expect(201);
    const email = `${f.invites}/${personId}/email`;
    const change = { email: 'Ada@New.example.com' };
    f.h.allowList.failNext('remove', 'UNAVAILABLE');
    await f.http.put(email).set(operator).send(change).expect(503);
    expect(await f.people.byIdentity('cloudflare', 'ada@example.com')).toMatchObject({
      id: personId,
    });
    const changed = await f.http.put(email).set(operator).send(change).expect(200);
    expect(changed.body.data).toEqual({ id: personId, name: 'Ada' });
    expect(await f.people.byIdentity('cloudflare', 'ada@example.com')).toBeNull();
    expect(await f.people.byIdentity('cloudflare', 'ada@new.example.com')).toMatchObject({
      id: personId,
    });
    for (const site of [f.site, f.other.site])
      expect(f.h.allowList.list(site)).toEqual(['ada@new.example.com']);
    expect(f.h.allowList.revoked).toEqual([{ audience: 'aud-acme', email: 'ada@example.com' }]);
    await f.http.put(email).set(operator).send(change).expect(200);
    const view = await getGrants().read(siteSubject(f.site.id, personId));
    expect(view.placesWith('work.edit')).toEqual([{ kind: 'product', id: TEST_IDS.productId }]);
    const bob = await f.http
      .post(f.invites)
      .set(operator)
      .send({ ...invite, email: 'bob@example.com', name: 'Bob' })
      .expect(201);
    await f.http
      .put(`${f.invites}/${bob.body.data.personId}/email`)
      .set(operator)
      .send(change)
      .expect(409);
    expect(f.h.allowList.list(f.site)).toEqual(['ada@new.example.com', 'bob@example.com']);
  });
});
