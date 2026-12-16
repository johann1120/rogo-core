// `GET /api/work-items` — the list across the line
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3), against
// the fakes: the store answers with ids, the route names projects from the
// org directory and functional areas from the store, and expands an area
// filter to the areas under it.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

const CODE_MAP = new Map([
  ['_rogo/policy.yaml', 'functionalArea: app\nname: App\npurpose: Everything.\n'],
  ['auth/_rogo/policy.yaml', 'functionalArea: auth\nname: Auth\npurpose: Login.\nparent: app\n'],
  [
    'auth/sso/_rogo/policy.yaml',
    'functionalArea: sso\nname: Single sign-on\npurpose: SAML.\nparent: auth\n',
  ],
]);

describe('GET /api/work-items', () => {
  let h: TestHarness;
  let customerId: string;
  let clientId: string;
  let projectId: string;
  let repositoryId: string;

  const create = (body: Record<string, unknown>) =>
    request(h.app)
      .post('/api/work-items')
      .send({ clientId, customerId, description: 'Something', ...body });

  const list = (query: Record<string, string>) =>
    request(h.app)
      .get('/api/work-items')
      .query({ customerId, ...query });

  beforeEach(() => {
    h = buildTestApp();
    const customer = first(h.store.customers.values());
    customerId = customer.id;
    clientId = customer.clientId;
    projectId = first(h.store.projects.keys());
    repositoryId = first(h.store.repositories.keys());
    h.store.branchFiles.set(`${repositoryId}:develop`, CODE_MAP);
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('names projects with their products, and functional areas with their path', async () => {
    const bug = await create({
      kind: 'bug',
      title: 'SSO loops',
      expected: 'It logs in',
      projectIds: [projectId],
      functionalAreas: [{ repositoryId, functionalAreaId: 'sso' }],
    });
    expect(bug.status).toBe(201);

    const res = await list({});
    expect(res.status).toBe(200);
    const product = first(h.store.products.values());
    const project = first(h.store.projects.values());
    expect(res.body.names.projects).toEqual({
      [projectId]: { name: project.name, productId: product.id, productName: product.name },
    });
    expect(res.body.names.functionalAreas[`${repositoryId}:sso`]).toEqual({
      name: 'Single sign-on',
      path: ['App', 'Auth'],
      repositoryName: first(h.store.repositories.values()).name,
    });
    expect(res.body.data[0]).toMatchObject({ displayNumber: 'B-1', severity: 'medium' });
  });

  it('leaves out the name of an area that left its code map', async () => {
    await create({
      kind: 'bug',
      title: 'SSO loops',
      expected: 'It logs in',
      projectIds: [projectId],
      functionalAreas: [{ repositoryId, functionalAreaId: 'sso' }],
    });
    h.store.branchFiles.set(
      `${repositoryId}:develop`,
      new Map([['_rogo/policy.yaml', 'functionalArea: app\nname: App\npurpose: Everything.\n']]),
    );
    await getFunctionalAreaStore().refresh(repositoryId);
    const res = await list({});
    expect(res.body.data[0].functionalAreas).toEqual([{ repositoryId, functionalAreaId: 'sso' }]);
    expect(res.body.names.functionalAreas).toEqual({});
  });

  // Step 2.4 (_plans/functional-areas/functional-area-hierarchy.md): a work item keeps the id it
  // was given; once the map renames it, the list resolves it on read — named as what it became,
  // matched by a filter on it, on anything above it, or on the old id — and a new work item may
  // still name the old id.
  it('resolves a former id on read: its name, and every filter that meets it', async () => {
    const sso = await create({
      kind: 'request',
      title: 'SAML metadata',
      projectIds: [projectId],
      functionalAreas: [{ repositoryId, functionalAreaId: 'sso' }],
    });
    await create({ kind: 'request', title: 'Elsewhere', projectIds: [projectId] });
    h.store.branchFiles.set(
      `${repositoryId}:develop`,
      new Map([
        [
          '_rogo/functional-area-list.yaml',
          [
            'functionalAreas:',
            '  - { id: app, name: App, purpose: Everything. }',
            '  - { id: auth, name: Auth, purpose: Login., parent: app }',
            '  - { id: single-sign-on, name: SSO, purpose: SAML., parent: auth, formerly: [sso] }',
            '',
          ].join('\n'),
        ],
        ['_rogo/policy.yaml', 'functionalAreas: [app]\n'],
        ['auth/_rogo/policy.yaml', 'functionalAreas: [auth]\n'],
        ['auth/sso/_rogo/policy.yaml', 'functionalAreas: [single-sign-on]\n'],
      ]),
    );
    await getFunctionalAreaStore().refresh(repositoryId);

    const all = await list({});
    expect(all.body.names.functionalAreas[`${repositoryId}:sso`]).toMatchObject({
      name: 'SSO',
      path: ['App', 'Auth'],
    });
    for (const id of ['single-sign-on', 'auth', 'sso']) {
      const res = await list({ functionalArea: `${repositoryId}:${id}` });
      expect(
        res.body.data.map((row: { id: string }) => row.id),
        id,
      ).toEqual([sso.body.data.id]);
    }
    const again = await create({
      kind: 'request',
      title: 'From an old retrospective',
      projectIds: [projectId],
      functionalAreas: [{ repositoryId, functionalAreaId: 'sso' }],
    });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
  });

  it('covers the areas under a parent when filtering by it', async () => {
    const sso = await create({
      kind: 'request',
      title: 'SAML metadata',
      projectIds: [projectId],
      functionalAreas: [{ repositoryId, functionalAreaId: 'sso' }],
    });
    await create({ kind: 'request', title: 'Elsewhere', projectIds: [projectId] });
    const res = await list({ functionalArea: `${repositoryId}:auth` });
    expect(res.body.data.map((row: { id: string }) => row.id)).toEqual([sso.body.data.id]);
    expect(res.body.total).toBe(1);
    expect(res.body.customerTotal).toBe(2);
  });

  it('takes repeated and comma-separated filter values, and counts every value', async () => {
    await create({ kind: 'request', title: 'Open', projectIds: [projectId] });
    await create({
      kind: 'request',
      title: 'Started',
      projectIds: [projectId],
      status: 'in_progress',
    });
    await create({ kind: 'request', title: 'Finished', projectIds: [projectId], status: 'done' });

    const open = await list({ status: 'todo,in_progress' });
    expect(open.body.data.map((row: { title: string }) => row.title)).toEqual(['Started', 'Open']);
    const repeated = await request(h.app).get(
      `/api/work-items?customerId=${customerId}&status=todo&status=done`,
    );
    expect(repeated.body.total).toBe(2);
    expect(open.body.counts.status).toEqual({ todo: 1, in_progress: 1, done: 1 });
    expect(open.body.counts.project).toEqual({ [projectId]: 3 });
  });

  it('refuses an unknown kind or status', async () => {
    expect((await list({ kind: 'story' })).status).toBe(400);
    expect((await list({ status: 'open' })).status).toBe(400);
  });
});
