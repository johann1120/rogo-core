import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { byText, siteFixture } from '../_helpers/site.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);
const { customerId, productId, projectId } = TEST_IDS;

const NONE = {
  canCreate: false,
  canAddNotes: false,
  canAddFiles: false,
  canAnswerQuestions: false,
  canTalkToAgent: false,
  canManageAreas: false,
  canOrderWork: false,
};
const REQUESTER = {
  ...NONE,
  canCreate: true,
  canAddNotes: true,
  canAddFiles: true,
  canAnswerQuestions: true,
  canTalkToAgent: true,
};
const OWNER = { ...REQUESTER, canManageAreas: true, canOrderWork: true };

interface Place {
  productId: string;
  role: string | null;
  can: typeof NONE;
  projects: { projectId: string; role: string; can: typeof NONE }[];
}
interface Me {
  person: { id: string; name: string };
  site: { name: string; link: string };
  places: Place[];
  otherSites: { name: string; link: string }[];
  lastPlace: { productId: string; projectId: string | null } | null;
}

async function me(f: Awaited<ReturnType<typeof siteFixture>>, headers: Record<string, string>) {
  const reply = await request(f.app).get('/site/v1/me').set(headers).expect(200);
  return (reply.body as { data: Me }).data;
}

describe('GET /site/v1/me', () => {
  it.each([
    ['viewer', NONE],
    ['requester', REQUESTER],
    ['product_owner', OWNER],
  ] as const)('gives a %s their places with the role and its switches', async (role, can) => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', role);
    const data = await me(f, ada.headers);
    expect(data.person).toEqual({ id: ada.id, name: 'ada' });
    expect(data.site).toEqual({ name: 'Acme', link: 'https://acme.example.com' });
    expect(data.places.map((place) => place.productId).toSorted(byText)).toEqual(
      [productId, f.otherProductId].toSorted(byText),
    );
    for (const place of data.places) {
      expect(place.role).toBe(role);
      expect(place.can).toEqual(can);
      for (const project of place.projects) expect(project).toMatchObject({ role, can });
    }
    const first = data.places.find((place) => place.productId === productId);
    expect(first?.projects.map((project) => project.projectId).toSorted(byText)).toEqual(
      [projectId, f.siblingProjectId].toSorted(byText),
    );
    expect(data.otherSites).toEqual([]);
    expect(data.lastPlace).toBeNull();
    expect(JSON.stringify(data)).not.toContain(customerId);
    expect(JSON.stringify(data)).not.toContain('ada@example.com');
  });

  it('lists only the project of a person with a role at one project', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'requester', { kind: 'project', id: projectId });
    const data = await me(f, ada.headers);
    expect(data.places).toHaveLength(1);
    expect(data.places[0]).toMatchObject({ productId, role: null, can: NONE });
    expect(data.places[0]?.projects).toEqual([
      expect.objectContaining({ projectId, role: 'requester', can: REQUESTER }),
    ]);
  });

  it('gives a different role at each place', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer', { kind: 'product', id: productId });
    await f.people.give(ada.id, 'product_owner', { kind: 'project', id: projectId });
    const data = await me(f, ada.headers);
    const place = data.places.find((entry) => entry.productId === productId);
    expect(place).toMatchObject({ role: 'viewer', can: NONE });
    const roles = new Map(place?.projects.map((project) => [project.projectId, project.role]));
    expect(roles.get(projectId)).toBe('product_owner');
    expect(roles.get(f.siblingProjectId)).toBe('viewer');
    expect(data.places.some((entry) => entry.productId === f.otherProductId)).toBe(false);
  });

  it('names another customer’s site by name and link only, and none the person has no role at', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer');
    const grace = await f.person('grace@example.com', 'viewer');
    await f.people.give(ada.id, 'requester', { kind: 'product', id: f.other.productId });
    expect((await me(f, ada.headers)).otherSites).toEqual([
      { name: 'Other', link: 'https://other.example.com' },
    ]);
    expect((await me(f, grace.headers)).otherSites).toEqual([]);
    const there = await me(f, f.as('ada@example.com', {}, f.other.site));
    expect(there.site.name).toBe('Other');
    expect(there.places.map((place) => place.productId)).toEqual([f.other.productId]);
    expect(there.otherSites).toEqual([{ name: 'Acme', link: 'https://acme.example.com' }]);
  });

  it('answers a person with no role at this customer with no places', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer', {
      kind: 'customer',
      id: f.other.customerId,
    });
    const data = await me(f, ada.headers);
    expect(data.places).toEqual([]);
    expect(data.otherSites).toEqual([{ name: 'Other', link: 'https://other.example.com' }]);
  });
});

describe('PUT /site/v1/me/last-place', () => {
  it('remembers the place per person, and forgets one the person no longer has', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer', { kind: 'project', id: projectId });
    const grace = await f.person('grace@example.com', 'viewer');
    const http = request(f.app);
    await http
      .put('/site/v1/me/last-place')
      .set(ada.headers)
      .send({ productId, projectId })
      .expect(204);
    expect((await me(f, ada.headers)).lastPlace).toEqual({ productId, projectId });
    expect((await me(f, grace.headers)).lastPlace).toBeNull();
    await http
      .put('/site/v1/me/last-place')
      .set(ada.headers)
      .send({ productId, projectId: null })
      .expect(204);
    expect((await me(f, ada.headers)).lastPlace).toEqual({ productId, projectId: null });
    const held = await f.people.grantsFor(ada.id);
    for (const grant of held) await f.people.remove(grant.id);
    await f.people.give(ada.id, 'viewer', { kind: 'product', id: f.otherProductId });
    expect((await me(f, ada.headers)).lastPlace).toBeNull();
  });

  it('refuses a place outside the person’s as not found', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer', { kind: 'project', id: projectId });
    const http = request(f.app);
    const put = (body: object) => http.put('/site/v1/me/last-place').set(ada.headers).send(body);
    for (const body of [
      { productId: f.other.productId, projectId: null },
      { productId, projectId: f.siblingProjectId },
      { productId: f.otherProductId, projectId: null },
      { productId, projectId: f.other.projectId },
    ]) {
      const reply = await put(body).expect(404);
      expect(reply.body).toEqual({ error: { code: 'NOT_FOUND', message: expect.any(String) } });
    }
    await put({ productId }).expect(400);
    expect((await me(f, ada.headers)).lastPlace).toBeNull();
  });
});

const query = (project?: string) => (project ? `?project=${project}` : '');
const path = (product: string, project?: string) =>
  `/site/v1/products/${product}/me/settings/work-list${query(project)}`;

describe('the work-list settings', () => {
  const mine = { areaIds: ['a1'], groupBy: 'none', status: 'line', owner: 'mine' };
  const defaults = { areaIds: [], groupBy: 'area', status: 'label', owner: 'everyone' };

  it.each([
    'area',
    'status',
    'kind',
    'askedBy',
    'none',
  ])('stores %s and respects an older save', async (grouping) => {
    const f = await siteFixture();
    const { headers } = await f.person('ada@example.com', 'viewer');
    const http = request(f.app);
    const expected = { ...mine, grouping, groupBy: grouping === 'area' ? 'area' : 'none' };
    await http
      .put(path(productId))
      .set(headers)
      .send({ ...mine, grouping })
      .expect(200, { data: expected });
    await http.get(path(productId)).set(headers).expect(200, { data: expected });
    await http.put(path(productId)).set(headers).send(defaults).expect(200);
    await http.get(path(productId)).set(headers).expect(200, { data: defaults });
  });

  it('keeps settings per person and place', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer');
    const grace = await f.person('grace@example.com', 'viewer');
    const http = request(f.app);
    expect((await http.get(path(productId)).set(ada.headers).expect(200)).body).toEqual({
      data: defaults,
    });
    const saved = await http.put(path(productId)).set(ada.headers).send(mine).expect(200);
    expect(saved.body).toEqual({ data: mine });
    expect((await http.get(path(productId)).set(ada.headers)).body).toEqual({ data: mine });
    for (const other of [path(f.otherProductId), path(productId, projectId)])
      expect((await http.get(other).set(ada.headers).expect(200)).body).toEqual({ data: defaults });
    expect((await http.get(path(productId)).set(grace.headers)).body).toEqual({ data: defaults });
    await http
      .put(path(productId, projectId))
      .set(ada.headers)
      .send({ ...mine, owner: 'everyone' })
      .expect(200);
    expect((await http.get(path(productId)).set(ada.headers)).body).toEqual({ data: mine });
  });

  it('refuses a place outside the person’s, another customer’s, and a malformed body', async () => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', 'viewer', { kind: 'project', id: projectId });
    const http = request(f.app);
    await http.get(path(productId)).set(ada.headers).expect(200);
    await http.get(path(productId, projectId)).set(ada.headers).expect(200);
    for (const outside of [
      path(productId, f.siblingProjectId),
      path(f.otherProductId),
      path(f.other.productId),
      path(productId, f.other.projectId),
    ]) {
      await http.get(outside).set(ada.headers).expect(404);
      await http.put(outside).set(ada.headers).send(mine).expect(404);
    }
    const bad = await http
      .put(path(productId))
      .set(ada.headers)
      .send({ ...mine, owner: 'all' })
      .expect(400);
    expect(bad.body).toEqual({ error: { code: 'INVALID', message: expect.any(String) } });
  });
});
