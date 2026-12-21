import { Router } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveSitePlace } from '../../src/organization/core/grants/site-place.js';
import { type GrantView, getGrants } from '../../src/organization/core/ports/Grants.port.js';
import { getOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import { getSiteCallers } from '../../src/organization/core/ports/SiteCallers.port.js';
import { siteSubject } from '../../src/shared/core/domain/site-subject.js';
import { ACCESS_HEADER, accessToken, siteFixture, TEST_CERTIFICATE } from '../_helpers/site.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);
const { customerId, productId, projectId } = TEST_IDS;
const email = 'ada@example.com';
const minutes = (count: number) => new Date(Date.now() + count * 60_000);

function probe() {
  const router = Router();
  const reached = vi.fn();
  router.get('/site/v1/undeclared', (_req, res) => {
    reached();
    res.json({ data: 'internal' });
  });
  return { router, reached };
}

describe('who is calling the site API', () => {
  it('refuses every call that does not prove both a site and a person', async () => {
    const { router, reached } = probe();
    const f = await siteFixture({ router });
    await f.person(email, 'requester');
    const good = f.as(email);
    const cases: [string, Record<string, string>][] = [
      ['no certificate', { [ACCESS_HEADER]: accessToken(good) }],
      ['an unknown certificate', { ...good, [TEST_CERTIFICATE]: 'f'.repeat(64) }],
      [
        'the certificate of another site',
        { ...good, [TEST_CERTIFICATE]: f.other.site.certificate },
      ],
      ['no token', { [TEST_CERTIFICATE]: f.site.certificate }],
      ['a token of another audience', f.as(email, { audience: 'aud-other' })],
      ['a token of another issuer', f.as(email, { team: 'other' })],
      ['an expired token', f.as(email, { issuedAt: minutes(-90), expiresAt: minutes(-1) })],
      ['a token not yet valid', f.as(email, { issuedAt: minutes(-1), notBefore: minutes(5) })],
      ['a service-only token', f.as(email, { commonName: 'service.access' })],
      ['an unknown email', f.as('nobody@example.com')],
      ['a token signed by an unknown key', { ...good, [ACCESS_HEADER]: `x.${accessToken(good)}` }],
    ];
    for (const [name, headers] of cases) {
      const reply = await request(f.app).get('/site/v1/undeclared').set(headers);
      expect(reply.status, name).toBe(401);
      expect(reply.body, name).toEqual({
        error: { code: 'NOT_ALLOWED', message: 'You are not allowed to do that.' },
      });
      expect(reply.headers['x-correlation-id'], name).toMatch(/^corr_/);
    }
    expect(reached).not.toHaveBeenCalled();
  });

  it('answers unavailable when the keys cannot be read', async () => {
    const { router } = probe();
    const f = await siteFixture({ router });
    const { headers } = await f.person(email, 'requester');
    f.h.siteTokens.failKeys(true);
    const reply = await request(f.app).get('/site/v1/undeclared').set(headers);
    expect(reply.status).toBe(503);
    expect(reply.body.error.code).toBe('UNAVAILABLE');
  });

  it('refuses a site route that declares no permission, even to an all-access person', async () => {
    const { router, reached } = probe();
    const f = await siteFixture({ router });
    const { id, headers } = await f.person(email);
    await f.people.give(id, 'super_admin', { kind: 'everything' });
    const reply = await request(f.app).get('/site/v1/undeclared').set(headers);
    expect(reply.status).toBe(403);
    expect(reply.body.error).toEqual({
      code: 'NOT_ALLOWED',
      message: 'You are not allowed to do that.',
    });
    expect(reached).not.toHaveBeenCalled();
  });

  it('names the person by an opaque subject that carries the site', async () => {
    const f = await siteFixture();
    const { id, headers } = await f.person(' Ada@Example.COM ', 'requester');
    const caller = await getSiteCallers().resolve({
      certificate: f.site.certificate.toUpperCase(),
      token: accessToken(headers),
    });
    expect(caller.actor).toEqual({
      kind: 'person',
      sub: siteSubject(f.site.id, id),
      personId: id,
      site: { id: f.site.id, customerId },
    });
    expect(caller.actor.sub).not.toContain('ada');
    expect(await getSiteCallers().current(caller.actor.sub)).toEqual(caller);
  });
});

const at = (view: GrantView, permission: 'work.view' | 'work.edit' | 'rogo.admin') =>
  view.placesWith(permission);

describe('a site person’s grants', () => {
  it('cuts an everything-grant and a client grant to the site’s customer', async () => {
    const f = await siteFixture();
    const admin = await f.person('admin@example.com');
    await f.people.give(admin.id, 'super_admin', { kind: 'everything' });
    const view = await getGrants().read(siteSubject(f.site.id, admin.id));
    const whole = [{ kind: 'customer', id: customerId }];
    expect(at(view, 'rogo.admin')).toEqual(whole);
    expect(await view.can('rogo.admin', 'everything')).toBe(false);
    expect(await view.can('work.view', { customerId })).toBe(true);
    expect(await view.can('work.view', { customerId: f.other.customerId })).toBe(false);
    expect(
      await view.can('work.view', {
        customerId: f.other.customerId,
        productId: f.other.productId,
        projectId: f.other.projectId,
      }),
    ).toBe(false);
    const client = await f.person('client@example.com', 'viewer', {
      kind: 'client',
      id: TEST_IDS.clientId,
    });
    const clientView = await getGrants().read(siteSubject(f.site.id, client.id));
    expect(at(clientView, 'work.view')).toEqual(whole);
    expect(
      at(await getGrants().read(siteSubject(f.other.site.id, client.id)), 'work.view'),
    ).toEqual(whole.map(() => ({ kind: 'customer', id: f.other.customerId })));
  });

  it('keeps only the grants under the site’s customer and reads them fresh', async () => {
    const f = await siteFixture();
    const both = await f.person('both@example.com', 'requester', {
      kind: 'product',
      id: TEST_IDS.productId,
    });
    await f.people.give(both.id, 'product_owner', { kind: 'customer', id: f.other.customerId });
    await f.people.give(both.id, 'viewer', { kind: 'product', id: f.other.productId });
    const here = siteSubject(f.site.id, both.id);
    expect(at(await getGrants().read(here), 'work.view')).toEqual([
      { kind: 'product', id: TEST_IDS.productId },
    ]);
    expect(at(await getGrants().read(siteSubject(f.other.site.id, both.id)), 'work.view')).toEqual(
      expect.arrayContaining([
        { kind: 'customer', id: f.other.customerId },
        { kind: 'product', id: f.other.productId },
      ]),
    );
    const held = await f.people.grantsFor(both.id);
    const grant = held.find((g) => g.place.kind === 'product' && g.place.id === productId);
    if (!grant) throw new Error('missing grant');
    await f.people.remove(grant.id);
    expect(at(await getGrants().read(here), 'work.view')).toEqual([]);
    await f.h.sites.remove(f.site.id);
    await f.people.give(both.id, 'viewer', { kind: 'customer', id: customerId });
    expect(at(await getGrants().read(here), 'work.view')).toEqual([]);
    expect(await getSiteCallers().current(here)).toBeNull();
    expect(at(await getGrants().read('site:not-a-subject'), 'work.view')).toEqual([]);
  });
});

const place = async (
  f: Awaited<ReturnType<typeof siteFixture>>,
  personId: string,
  named: { productId: unknown; project?: unknown },
  permission: 'work.view' | 'work.edit' = 'work.view',
) =>
  resolveSitePlace(
    await getGrants().read(siteSubject(f.site.id, personId)),
    { id: f.site.id, customerId },
    { productId: named.productId, project: named.project },
    permission,
    getOrgDirectory(),
  );

describe('the site place', () => {
  it('finds a product of the site’s customer and nothing else', async () => {
    const f = await siteFixture();
    const { id } = await f.person(email, 'requester');
    expect(await place(f, id, { productId })).toEqual({
      status: 200,
      place: {
        customerId,
        productId,
        canAnswer: expect.any(Function),
        canControl: expect.any(Function),
        projectIds: null,
        named: false,
      },
    });
    expect(await place(f, id, { productId, project: projectId })).toEqual({
      status: 200,
      place: {
        customerId,
        productId,
        canAnswer: expect.any(Function),
        canControl: expect.any(Function),
        projectIds: null,
        named: false,
      },
    });
    for (const named of [
      { productId: f.other.productId },
      { productId: 'not-an-id' },
      { productId: undefined },
      { productId, project: f.other.projectId },
      { productId: f.otherProductId, project: projectId },
      { productId, project: 'not-an-id' },
      { productId, project: [projectId] },
    ]) {
      expect(await place(f, id, named), JSON.stringify(named)).toEqual({ status: 404 });
    }
  });

  it('refuses project grants and authorizes the whole product', async () => {
    const f = await siteFixture();
    const { id } = await f.person(email, 'viewer', { kind: 'product', id: TEST_IDS.productId });
    expect(await place(f, id, { productId })).toEqual({
      status: 200,
      place: {
        customerId,
        productId,
        canAnswer: expect.any(Function),
        canControl: expect.any(Function),
        projectIds: null,
        named: false,
      },
    });
    await expect(f.people.give(id, 'viewer', { kind: 'project', id: projectId })).rejects.toThrow(
      'INVALID_GRANT',
    );
    expect(await place(f, id, { productId, project: f.siblingProjectId })).toMatchObject({
      status: 200,
      place: { projectIds: null },
    });
    expect(await place(f, id, { productId: f.otherProductId })).toEqual({ status: 404 });
    expect(await place(f, id, { productId }, 'work.edit')).toEqual({ status: 403 });
    expect(await place(f, id, { productId, project: projectId }, 'work.edit')).toEqual({
      status: 403,
    });
  });

  it('gives an all-access person nothing of another customer', async () => {
    const f = await siteFixture();
    const { id } = await f.person(email);
    await f.people.give(id, 'super_admin', { kind: 'everything' });
    expect((await place(f, id, { productId })).status).toBe(200);
    expect(await place(f, id, { productId: f.other.productId })).toEqual({ status: 404 });
    expect(await place(f, id, { productId, project: f.other.projectId })).toEqual({ status: 404 });
  });
});
