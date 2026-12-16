// The work item routes under /api/work-items
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1), against
// the fakes: the five routes, the 422s with every problem at once, STALE and
// HAS_DUPLICATES, and the checks against org data and the code map.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000bb01';

interface Scope {
  clientId: string;
  customerId: string;
  projectId: string;
  repositoryId: string;
}

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

function scopeOf(h: TestHarness): Scope {
  return {
    clientId: first(h.store.clients.keys()),
    customerId: first(h.store.customers.keys()),
    projectId: first(h.store.projects.keys()),
    repositoryId: first(h.store.repositories.keys()),
  };
}

describe('/api/work-items', () => {
  let h: TestHarness;
  let s: Scope;

  const bug = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    kind: 'bug',
    clientId: s.clientId,
    customerId: s.customerId,
    title: 'Login fails',
    description: 'It 500s',
    expected: 'It logs in',
    projectIds: [s.projectId],
    ...overrides,
  });

  const create = (body: Record<string, unknown>) =>
    request(h.app).post('/api/work-items').set('x-test-user', 'ops@example.com').send(body);

  beforeEach(() => {
    h = buildTestApp();
    s = scopeOf(h);
    h.store.branchFiles.set(
      `${s.repositoryId}:develop`,
      new Map([
        ['_rogo/policy.yaml', 'functionalArea: app\nname: App\npurpose: Everything.\n'],
        [
          'auth/_rogo/policy.yaml',
          'functionalArea: auth\nname: Auth\npurpose: Login.\nparent: app\n',
        ],
      ]),
    );
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('creates a work item: its number, its display number, who made it', async () => {
    const res = await create(
      bug({ functionalAreas: [{ repositoryId: s.repositoryId, functionalAreaId: 'auth' }] }),
    );
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      kind: 'bug',
      number: 1,
      displayNumber: 'B-1',
      severity: 'medium',
      status: 'todo',
      createdBy: { kind: 'person', name: 'ops@example.com' },
      functionalAreas: [{ repositoryId: s.repositoryId, functionalAreaId: 'auth' }],
    });
    const next = await create({ ...bug(), kind: 'request', expected: undefined });
    expect(next.body.data).toMatchObject({ number: 2, displayNumber: 'RQ-2' });
  });

  // _plans/work-item-kind-fields.md 2.4: a Bug's proposed fix is its own field, saved, read back
  // and edited like its steps.
  it('saves, reads back and edits a Bug’s proposed fix', async () => {
    const created = await create(bug({ proposedFix: 'Retry the token refresh' }));
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ proposedFix: 'Retry the token refresh' });
    const id = String(created.body.data.id);
    const read = await request(h.app)
      .get(`/api/work-items/${id}`)
      .query({ customerId: s.customerId });
    expect(read.body.data).toMatchObject({ proposedFix: 'Retry the token refresh' });
    expect(read.body.data.description).toBe('It 500s');
    const edited = await request(h.app)
      .patch(`/api/work-items/${id}`)
      .send({
        ...bug({ proposedFix: 'Refresh before expiry' }),
        updatedAt: created.body.data.updatedAt,
      });
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ proposedFix: 'Refresh before expiry' });
    const cleared = await request(h.app)
      .patch(`/api/work-items/${id}`)
      .send({ ...bug(), updatedAt: edited.body.data.updatedAt });
    expect(cleared.body.data).toMatchObject({ proposedFix: null });
  });

  it('answers 422 with every problem at once, shape and rules together', async () => {
    const res = await create(bug({ title: ' ', expected: '', projectIds: [], status: 'canceled' }));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    const fields = res.body.error.details.problems.map((p: { field: string }) => p.field);
    expect(fields).toEqual(
      expect.arrayContaining(['title', 'expected', 'projectIds', 'cancelReason']),
    );
    const expected = res.body.error.details.problems.find(
      (p: { field: string }) => p.field === 'expected',
    );
    expect(expected.message).toBe('Say what should happen.');
  });

  it('checks the org: the client is the customer’s, the project is the customer’s', async () => {
    const wrongClient = await create(bug({ clientId: OTHER_CUSTOMER }));
    expect(wrongClient.status).toBe(422);
    expect(wrongClient.body.error.details.problems).toContainEqual({
      field: 'customerId',
      message: "The customer is not one of the client's.",
    });
    const wrongProject = await create(bug({ projectIds: [OTHER_CUSTOMER] }));
    expect(wrongProject.status).toBe(422);
    expect(wrongProject.body.error.details.problems[0].field).toBe('projectIds');
  });

  it('refuses a functional area not in the code map of its projects’ repositories', async () => {
    const res = await create(
      bug({
        functionalAreas: [
          { repositoryId: s.repositoryId, functionalAreaId: 'auth' },
          { repositoryId: s.repositoryId, functionalAreaId: 'payments' },
        ],
      }),
    );
    expect(res.status).toBe(422);
    expect(res.body.error.details.problems).toEqual([
      {
        field: 'functionalAreas.1',
        message: 'Not in the code map of a repository of its projects.',
      },
    ]);
  });

  it('keeps an area that left the code map on a save that does not add it', async () => {
    const created = await create(
      bug({ functionalAreas: [{ repositoryId: s.repositoryId, functionalAreaId: 'auth' }] }),
    );
    // `auth` leaves the code map, and the store has refreshed since.
    h.store.branchFiles.set(
      `${s.repositoryId}:develop`,
      new Map([['_rogo/policy.yaml', 'functionalArea: app\nname: App\npurpose: Everything.\n']]),
    );
    const map = await getFunctionalAreaStore().refresh(s.repositoryId);
    expect(map?.index.areas.map((a) => a.area)).toEqual(['app']);
    const res = await request(h.app)
      .patch(`/api/work-items/${String(created.body.data.id)}`)
      .send({
        ...bug({ title: 'Renamed' }),
        functionalAreas: created.body.data.functionalAreas,
        updatedAt: created.body.data.updatedAt,
      });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      title: 'Renamed',
      functionalAreas: [{ repositoryId: s.repositoryId, functionalAreaId: 'auth' }],
    });
  });

  it('reads a work item within its customer only, and an Initiative with its Epics', async () => {
    const initiative = await create({
      kind: 'initiative',
      clientId: s.clientId,
      customerId: s.customerId,
      title: 'Fewer failed logins',
      description: 'Nobody is locked out',
    });
    expect(initiative.status).toBe(201);
    const epic = await create({
      kind: 'epic',
      clientId: s.clientId,
      customerId: s.customerId,
      title: 'Passwordless',
      description: 'Magic links',
      projectIds: [s.projectId],
      initiativeId: initiative.body.data.id,
    });
    expect(epic.status).toBe(201);

    const read = await request(h.app)
      .get(`/api/work-items/${String(initiative.body.data.id)}`)
      .query({ customerId: s.customerId });
    expect(read.status).toBe(200);
    expect(read.body.data.epics).toEqual([
      expect.objectContaining({ id: epic.body.data.id, displayNumber: 'E-2' }),
    ]);

    const elsewhere = await request(h.app)
      .get(`/api/work-items/${String(initiative.body.data.id)}`)
      .query({ customerId: OTHER_CUSTOMER });
    expect(elsewhere.status).toBe(404);
  });

  it('finds a work item by the number a person reads', async () => {
    const created = await create(bug());
    for (const number of ['B-1', 'b-1', '1']) {
      const res = await request(h.app)
        .get(`/api/work-items/by-number/${number}`)
        .query({ customerId: s.customerId });
      expect(res.status).toBe(200);
      expect(res.body.data.id).toBe(created.body.data.id);
    }
    const missing = await request(h.app)
      .get('/api/work-items/by-number/B-9')
      .query({ customerId: s.customerId });
    expect(missing.status).toBe(404);
    const elsewhere = await request(h.app)
      .get('/api/work-items/by-number/B-1')
      .query({ customerId: OTHER_CUSTOMER });
    expect(elsewhere.status).toBe(404);
  });

  it('refuses an Epic whose Initiative is not an Initiative of the customer', async () => {
    const request_ = await create({ ...bug(), kind: 'request', expected: undefined });
    const res = await create({
      kind: 'epic',
      clientId: s.clientId,
      customerId: s.customerId,
      title: 'Passwordless',
      description: 'Magic links',
      projectIds: [s.projectId],
      initiativeId: request_.body.data.id,
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details.problems[0].field).toBe('initiativeId');
  });

  it('refuses a change of kind or client', async () => {
    const created = await create(bug());
    const res = await request(h.app)
      .patch(`/api/work-items/${String(created.body.data.id)}`)
      .send({
        ...bug(),
        kind: 'request',
        expected: undefined,
        updatedAt: created.body.data.updatedAt,
      });
    expect(res.status).toBe(422);
    expect(res.body.error.details.problems[0].field).toBe('kind');
  });

  it('answers 409 STALE with the current work item, and overwrites nothing', async () => {
    const created = await create(bug());
    const id = String(created.body.data.id);
    const first = await request(h.app).patch(`/api/work-items/${id}/status`).send({
      customerId: s.customerId,
      status: 'in_progress',
      updatedAt: created.body.data.updatedAt,
    });
    expect(first.status).toBe(200);

    const stale = await request(h.app)
      .patch(`/api/work-items/${id}`)
      .send({ ...bug({ title: 'Lost' }), updatedAt: created.body.data.updatedAt });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE');
    expect(stale.body.error.details.current).toMatchObject({
      title: 'Login fails',
      status: 'in_progress',
    });
  });

  it('sets a status with its cancel reason, and refuses one without', async () => {
    const survivor = await create(bug());
    const copy = await create(bug());
    const refused = await request(h.app)
      .patch(`/api/work-items/${String(copy.body.data.id)}/status`)
      .send({ customerId: s.customerId, status: 'canceled', updatedAt: copy.body.data.updatedAt });
    expect(refused.status).toBe(422);
    expect(refused.body.error.details.problems).toEqual([
      { field: 'cancelReason', message: 'Say why it is canceled.' },
    ]);

    const canceled = await request(h.app)
      .patch(`/api/work-items/${String(copy.body.data.id)}/status`)
      .send({
        customerId: s.customerId,
        status: 'canceled',
        cancelReason: 'duplicate',
        duplicateOfId: survivor.body.data.id,
        updatedAt: copy.body.data.updatedAt,
      });
    expect(canceled.status).toBe(200);
    expect(canceled.body.data).toMatchObject({
      status: 'canceled',
      cancelReason: 'duplicate',
      duplicateOfId: survivor.body.data.id,
    });
  });

  it('refuses to delete a work item others duplicate, naming them', async () => {
    const survivor = await create(bug());
    const copy = await create(
      bug({ status: 'canceled', cancelReason: 'duplicate', duplicateOfId: survivor.body.data.id }),
    );
    expect(copy.status).toBe(201);
    const refused = await request(h.app)
      .delete(`/api/work-items/${String(survivor.body.data.id)}`)
      .query({ customerId: s.customerId });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('HAS_DUPLICATES');
    expect(refused.body.error.message).toBe(
      'B-2 is marked a duplicate of it, so it cannot be deleted.',
    );

    const gone = await request(h.app)
      .delete(`/api/work-items/${String(copy.body.data.id)}`)
      .query({ customerId: s.customerId });
    expect(gone.status).toBe(204);
    const missing = await request(h.app)
      .delete(`/api/work-items/${String(copy.body.data.id)}`)
      .query({ customerId: s.customerId });
    expect(missing.status).toBe(404);
  });

  it("lists the customer's work items, most recently updated first", async () => {
    const a = await create(bug({ title: 'First' }));
    await create(bug({ title: 'Second' }));
    // Past the millisecond Second was written in, so the order is not a tie.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const done = await request(h.app)
      .patch(`/api/work-items/${String(a.body.data.id)}/status`)
      .send({ customerId: s.customerId, status: 'done', updatedAt: a.body.data.updatedAt });
    expect(done.status).toBe(200);
    const res = await request(h.app).get('/api/work-items').query({ customerId: s.customerId });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.data.map((row: { title: string }) => row.title)).toEqual(['First', 'Second']);
    expect(res.body.data[0]).toMatchObject({ displayNumber: 'B-1', status: 'done' });
    const none = await request(h.app).get('/api/work-items').query({ customerId: OTHER_CUSTOMER });
    expect(none.body.data).toEqual([]);
  });
});
