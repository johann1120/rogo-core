import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// A work item's change requests over HTTP (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d), against the fakes: the view with its summaries from one read,
// the list's column from one read, a person's link and each of its refusals,
// unlink, an Epic's plan gaining a version, delete refused with CRs,
// readyToClose, Make it an Epic, and the work item of a CR — 500 at once.

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants } from '../../src/organization/core/ports/Grants.port.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId, repositoryId } = TEST_IDS;

const byText = (a: string, b: string): number => a.localeCompare(b);

describe('/api/work-items — change requests', () => {
  let h: TestHarness;

  const create = async (body: Record<string, unknown>) => {
    const res = await request(h.app)
      .post('/api/work-items')
      .send({
        clientId,
        customerId,
        title: 'A work item',
        description: 'Something',
        projectIds: [projectId],
        ...body,
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as { id: string; displayNumber: string; updatedAt: string };
  };

  const view = (id: string) =>
    request(h.app).get(`/api/work-items/${id}/change-requests?customerId=${customerId}`);

  const link = (id: string, body: Record<string, unknown>) =>
    request(h.app)
      .post(`/api/work-items/${id}/change-requests/link`)
      .send({ customerId, ...body });

  const current = async (id: string): Promise<string> => {
    const res = await request(h.app).get(`/api/work-items/${id}?customerId=${customerId}`);
    return (res.body.data as { updatedAt: string }).updatedAt;
  };

  function otherProduct(): string {
    const now = new Date();
    const id = randomUUID();
    h.store.products.set(id, {
      id,
      customerId,
      name: 'Other Product',
      description: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    return id;
  }

  // A repository of a project the work items here do not name: of their product, or of the one given.
  function otherRepository(productId: string = TEST_IDS.productId): string {
    const now = new Date();
    const otherProject = randomUUID();
    const otherRepo = randomUUID();
    h.store.projects.set(otherProject, {
      id: otherProject,
      productId,
      name: 'Other Project',
      description: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    h.store.repositories.set(otherRepo, {
      id: otherRepo,
      projectId: otherProject,
      name: 'Other Repository',
      description: null,
      repoUrl: 'https://example.com/other.git',
      defaultBranch: 'main',
      clonePath: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    return otherRepo;
  }

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(() => {
    resetAllPorts();
    vi.restoreAllMocks();
  });

  it('links a CR by hand: In Progress from To Do, the lines it covers, linked by hand', async () => {
    const bug = await create({
      kind: 'bug',
      title: 'Login fails',
      expected: 'It logs in',
      acceptanceCriteria: 'It is fast\nIt is logged',
    });
    const cr = await seedChangeRequest(h, { title: 'Fix the login', status: 'design' });
    const res = await link(bug.id, {
      changeRequestId: cr.id,
      covers: ['DW1', 'DW3'],
      updatedAt: bug.updatedAt,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.workItem).toMatchObject({ id: bug.id, status: 'in_progress' });
    expect(res.body.data.changeRequests).toMatchObject({
      changeRequests: [
        {
          changeRequestId: cr.id,
          repositoryId,
          position: 1,
          covers: [
            { id: 'DW1', text: 'It logs in' },
            { id: 'DW3', text: 'It is logged' },
          ],
          after: [],
          source: { feature: 'manual', id: null },
          summary: {
            id: cr.id,
            displayNumber: `CR-${String(cr.number)}`,
            title: 'Fix the login',
            status: 'design',
            repositoryName: 'Test Repository',
          },
        },
      ],
      uncovered: [{ id: 'DW2', text: 'It is fast' }],
      plan: null,
      readyToClose: false,
    });
    expect(res.body.data.changeRequests.doneWhen).toHaveLength(3);
  });

  it('reads the view with its summaries from one read of the CR workflow', async () => {
    const epic = await create({ kind: 'epic', acceptanceCriteria: 'A\nB' });
    const a = await seedChangeRequest(h, { status: 'implementation' });
    const b = await seedChangeRequest(h, { status: 'draft' });
    const port = getWorkItemChangeRequests();
    const source = { feature: 'cr-intake', id: randomUUID() };
    await port.link(
      epic.id,
      {
        changeRequestId: a.id,
        repositoryId,
        covers: [{ id: 'DW1', text: 'A' }],
        after: [],
        source,
      },
      EVERYONE,
    );
    await port.link(
      epic.id,
      {
        changeRequestId: b.id,
        repositoryId,
        covers: [{ id: 'DW2', text: 'B' }],
        after: [a.id],
        source,
      },
      EVERYONE,
    );
    await port.recordPlan(
      epic.id,
      {
        waves: [
          { changeRequests: [a.id], why: 'First' },
          { changeRequests: [b.id], why: 'Next' },
        ],
      },
      source,
    );
    const summaries = vi.spyOn(h.changeRequestGateway, 'summaries');
    const res = await view(epic.id);
    expect(res.status).toBe(200);
    expect(summaries).toHaveBeenCalledTimes(1);
    expect(
      res.body.data.changeRequests.map((c: { changeRequestId: string }) => c.changeRequestId),
    ).toEqual([a.id, b.id]);
    expect(res.body.data.changeRequests[1].after).toEqual([a.id]);
    expect(res.body.data.uncovered).toEqual([]);
    expect(res.body.data.plan).toMatchObject({ version: 1, source });
    // Whether each one's turn has come, decided here (stage 3, 6b).
    const [first, second] = res.body.data.changeRequests as {
      createdAt: string;
      readiness: unknown;
    }[];
    expect(first?.readiness).toEqual({ kind: 'ready', since: first?.createdAt });
    expect(second?.readiness).toEqual({
      kind: 'waits',
      on: [
        {
          kind: 'change_request',
          id: a.id,
          displayNumber: `CR-${String(a.number)}`,
          status: 'implementation',
        },
      ],
    });
  });

  it('fills the list’s Change requests column from one read for the page', async () => {
    const epic = await create({ kind: 'epic' });
    const request_ = await create({ kind: 'request' });
    const a = await seedChangeRequest(h, { status: 'design' });
    const b = await seedChangeRequest(h, { status: 'completed' });
    const c = await seedChangeRequest(h, { status: 'draft' });
    const port = getWorkItemChangeRequests();
    for (const id of [a.id, b.id]) {
      await port.link(
        epic.id,
        {
          changeRequestId: id,
          repositoryId,
          covers: [],
          after: [],
          source: { feature: 'manual', id: null },
        },
        EVERYONE,
      );
    }
    await port.link(
      request_.id,
      {
        changeRequestId: c.id,
        repositoryId,
        covers: [],
        after: [],
        source: { feature: 'manual', id: null },
      },
      EVERYONE,
    );
    const summaries = vi.spyOn(h.changeRequestGateway, 'summaries');
    const res = await request(h.app).get(`/api/work-items?customerId=${customerId}`);
    expect(res.status).toBe(200);
    expect(summaries).toHaveBeenCalledTimes(1);
    const row = (id: string) =>
      (res.body.data as { id: string; changeRequestIds: string[] }[]).find((r) => r.id === id);
    expect(row(epic.id)?.changeRequestIds).toEqual([a.id, b.id]);
    expect(row(request_.id)?.changeRequestIds).toEqual([c.id]);
    const summariesById = res.body.changeRequests as Record<string, { status: string }>;
    expect(Object.keys(summariesById).toSorted(byText)).toEqual(
      [a.id, b.id, c.id].toSorted(byText),
    );
    expect(summariesById[b.id]).toMatchObject({ status: 'completed' });
  });

  it('refuses a CR that already has a work item, naming it', async () => {
    const first = await create({ kind: 'request', title: 'First' });
    const second = await create({ kind: 'request', title: 'Second' });
    const cr = await seedChangeRequest(h);
    await link(first.id, { changeRequestId: cr.id, updatedAt: first.updatedAt });
    const res = await link(second.id, { changeRequestId: cr.id, updatedAt: second.updatedAt });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_LINKED');
    expect(res.body.error.details.workItem).toMatchObject({
      id: first.id,
      displayNumber: first.displayNumber,
    });
  });

  it("refuses a CR outside the work item's product's repositories", async () => {
    const request_ = await create({ kind: 'request' });
    const cr = await seedChangeRequest(h, { repositoryId: otherRepository(otherProduct()) });
    const res = await link(request_.id, { changeRequestId: cr.id, updatedAt: request_.updatedAt });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('OUTSIDE_ITS_REPOSITORIES');
    expect(res.body.error.message).toContain('Other Repository');
  });

  it("links a CR in a repository of another project of the work item's product", async () => {
    const request_ = await create({ kind: 'request' });
    const cr = await seedChangeRequest(h, { repositoryId: otherRepository() });
    const res = await link(request_.id, { changeRequestId: cr.id, updatedAt: request_.updatedAt });
    expect(res.status).toBe(200);
  });

  it('refuses a second CR on a Request until the first is cancelled or failed', async () => {
    const request_ = await create({ kind: 'request' });
    const first = await seedChangeRequest(h, { status: 'design' });
    const second = await seedChangeRequest(h);
    await link(request_.id, { changeRequestId: first.id, updatedAt: request_.updatedAt });
    const refused = await link(request_.id, {
      changeRequestId: second.id,
      updatedAt: await current(request_.id),
    });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('ALREADY_HAS_A_CHANGE_REQUEST');
    expect(refused.body.error.details.changeRequests).toMatchObject([{ id: first.id }]);

    await setCrFixtureStatus(h.store, first.id, 'cancelled');
    const linked = await link(request_.id, {
      changeRequestId: second.id,
      updatedAt: await current(request_.id),
    });
    expect(linked.status).toBe(200);
    expect(linked.body.data.changeRequests.changeRequests).toHaveLength(2);
  });

  it('refuses a stale version, an unknown line, an unknown CR and an Initiative', async () => {
    const request_ = await create({ kind: 'request', acceptanceCriteria: 'One line' });
    const initiative = await create({ kind: 'initiative', projectIds: [] });
    const cr = await seedChangeRequest(h);
    const stale = await link(request_.id, {
      changeRequestId: cr.id,
      updatedAt: new Date(Date.parse(request_.updatedAt) - 1000).toISOString(),
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE');
    const line = await link(request_.id, {
      changeRequestId: cr.id,
      covers: ['DW2'],
      updatedAt: request_.updatedAt,
    });
    expect(line.status).toBe(422);
    expect(line.body.error.details.problems).toEqual([
      { field: 'covers', message: 'It has no "Done when" line DW2.' },
    ]);
    const missing = await link(request_.id, {
      changeRequestId: randomUUID(),
      updatedAt: request_.updatedAt,
    });
    expect(missing.status).toBe(404);
    const onInitiative = await link(initiative.id, {
      changeRequestId: cr.id,
      updatedAt: initiative.updatedAt,
    });
    expect(onInitiative.status).toBe(409);
    expect(onInitiative.body.error.code).toBe('TAKES_NO_CHANGE_REQUESTS');
    expect((await view(request_.id)).body.data.changeRequests).toEqual([]);
  });

  it("gives an Epic's plan a version with a hand link, after its last wave by default", async () => {
    const epic = await create({ kind: 'epic' });
    const a = await seedChangeRequest(h);
    const b = await seedChangeRequest(h);
    const source = { feature: 'cr-intake', id: randomUUID() };
    const port = getWorkItemChangeRequests();
    await port.link(
      epic.id,
      {
        changeRequestId: a.id,
        repositoryId,
        covers: [],
        after: [],
        source,
      },
      EVERYONE,
    );
    await port.recordPlan(
      epic.id,
      { goals: ['G'], waves: [{ changeRequests: [a.id], why: 'W' }] },
      source,
    );
    const res = await link(epic.id, { changeRequestId: b.id, updatedAt: await current(epic.id) });
    expect(res.status).toBe(200);
    const linked = res.body.data.changeRequests;
    expect(linked.changeRequests[1]).toMatchObject({
      changeRequestId: b.id,
      after: [a.id],
      position: 2,
    });
    expect(linked.plan.version).toBe(2);
    expect(linked.plan.plan.goals).toEqual(['G']);
    expect(
      linked.plan.plan.waves.map((w: { changeRequests: string[] }) => w.changeRequests),
    ).toEqual([[a.id], [b.id]]);
  });

  it('unlinks a hand link; an intake link stays', async () => {
    const epic = await create({ kind: 'epic' });
    const byIntake = await seedChangeRequest(h);
    const byHand = await seedChangeRequest(h);
    await getWorkItemChangeRequests().link(
      epic.id,
      {
        changeRequestId: byIntake.id,
        repositoryId,
        covers: [],
        after: [],
        source: { feature: 'cr-intake', id: randomUUID() },
      },
      EVERYONE,
    );
    await link(epic.id, {
      changeRequestId: byHand.id,
      after: [],
      updatedAt: await current(epic.id),
    });
    const unlink = (changeRequestId: string) =>
      request(h.app)
        .post(`/api/work-items/${epic.id}/change-requests/unlink`)
        .send({ customerId, changeRequestId });
    const refused = await unlink(byIntake.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('NOT_LINKED_BY_HAND');
    const res = await unlink(byHand.id);
    expect(res.status).toBe(200);
    expect(
      res.body.data.changeRequests.changeRequests.map(
        (c: { changeRequestId: string }) => c.changeRequestId,
      ),
    ).toEqual([byIntake.id]);
  });

  it('refuses to delete a work item with CRs, naming them; a CR that is gone does not count', async () => {
    const request_ = await create({ kind: 'request' });
    const cr = await seedChangeRequest(h, { title: 'Reopen', status: 'design' });
    await link(request_.id, { changeRequestId: cr.id, updatedAt: request_.updatedAt });
    const del = () =>
      request(h.app).delete(`/api/work-items/${request_.id}?customerId=${customerId}`);
    const refused = await del();
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('HAS_CHANGE_REQUESTS');
    expect(refused.body.error.message).toBe(`It has a change request: CR-${String(cr.number)}.`);
    expect(refused.body.error.details.changeRequests).toMatchObject([
      { id: cr.id, title: 'Reopen' },
    ]);

    h.store.changeRequests.delete(cr.id);
    const deleted = await del();
    expect(deleted.status).toBe(204);
    expect(h.workItems.links.size).toBe(0);
  });

  it('is ready to close once every CR is closed and one completed', async () => {
    const epic = await create({ kind: 'epic' });
    const a = await seedChangeRequest(h, { status: 'completed' });
    const b = await seedChangeRequest(h, { status: 'implementation' });
    const port = getWorkItemChangeRequests();
    for (const id of [a.id, b.id]) {
      await port.link(
        epic.id,
        {
          changeRequestId: id,
          repositoryId,
          covers: [],
          after: [],
          source: { feature: 'manual', id: null },
        },
        EVERYONE,
      );
    }
    expect((await view(epic.id)).body.data.readyToClose).toBe(false);
    await setCrFixtureStatus(h.store, b.id, 'cancelled');
    expect((await view(epic.id)).body.data.readyToClose).toBe(true);

    // Mark done is the status route's; once done, it is no longer offered.
    const done = await request(h.app)
      .patch(`/api/work-items/${epic.id}/status`)
      .send({ customerId, status: 'done', updatedAt: await current(epic.id) });
    expect(done.status).toBe(200);
    expect((await view(epic.id)).body.data.readyToClose).toBe(false);
  });

  it('is not ready to close when every CR ended without one completed', async () => {
    const request_ = await create({ kind: 'request' });
    const cr = await seedChangeRequest(h, { status: 'failed' });
    await link(request_.id, { changeRequestId: cr.id, updatedAt: request_.updatedAt });
    expect((await view(request_.id)).body.data.readyToClose).toBe(false);
  });

  it('makes a Request an Epic: E- and the same number, the text moved, projects added', async () => {
    const other = otherRepository();
    const otherProject = h.store.repositories.get(other)?.projectId ?? '';
    const rq = await create({
      kind: 'request',
      title: 'Audit both sides',
      description: 'Record who did what.',
      why: 'Auditors ask.',
      acceptanceCriteria: 'Every step is recorded',
    });
    const res = await request(h.app)
      .post(`/api/work-items/${rq.id}/convert-to-epic`)
      .send({ customerId, projectIds: [otherProject], updatedAt: rq.updatedAt });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: rq.id,
      kind: 'epic',
      displayNumber: rq.displayNumber.replace('RQ-', 'E-'),
      description: 'Record who did what.\n\n## Why it matters\n\nAuditors ask.',
      acceptanceCriteria: 'Every step is recorded',
    });
    expect((res.body.data.projectIds as string[]).toSorted(byText)).toEqual(
      [projectId, otherProject].toSorted(byText),
    );
    const byNumber = await request(h.app).get(
      `/api/work-items/by-number/${rq.displayNumber}?customerId=${customerId}`,
    );
    expect(byNumber.body.data.kind).toBe('epic');
  });

  it('refuses to make one with a CR an Epic', async () => {
    const rq = await create({ kind: 'request' });
    const cr = await seedChangeRequest(h);
    await link(rq.id, { changeRequestId: cr.id, updatedAt: rq.updatedAt });
    const res = await request(h.app)
      .post(`/api/work-items/${rq.id}/convert-to-epic`)
      .send({ customerId, updatedAt: await current(rq.id) });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('HAS_CHANGE_REQUESTS');
  });

  it("searches the CRs of its product's repositories by number, with the work item each has", async () => {
    const rq = await create({ kind: 'request' });
    const mine = await seedChangeRequest(h, { title: 'Reopen a closed change request' });
    await seedChangeRequest(h, {
      repositoryId: otherRepository(otherProduct()),
      title: 'Reopen elsewhere',
    });
    const taken = await create({ kind: 'bug', expected: 'x' });
    await link(taken.id, { changeRequestId: mine.id, updatedAt: taken.updatedAt });
    const res = await request(h.app).get(
      `/api/work-items/${rq.id}/change-requests/search?customerId=${customerId}&q=reopen`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      id: mine.id,
      workItem: { id: taken.id, displayNumber: taken.displayNumber },
    });
    const byNumber = await request(h.app).get(
      `/api/work-items/${rq.id}/change-requests/search?customerId=${customerId}&q=CR-${String(mine.number)}`,
    );
    expect(byNumber.body.data.map((c: { id: string }) => c.id)).toEqual([mine.id]);
  });

  it('limits customer-wide search and refuses to start past a predecessor outside the project', async () => {
    const item = await create({ kind: 'request' });
    const mine = await seedChangeRequest(h, { title: 'Change here' });
    const elsewhere = await seedChangeRequest(h, {
      repositoryId: otherRepository(),
      title: 'Change elsewhere',
    });
    await link(item.id, { changeRequestId: mine.id, updatedAt: item.updatedAt }).expect(200);
    await h.workItems.putChangeRequestOrder(customerId, {
      changeRequestId: mine.id,
      afterId: elsewhere.id,
      note: 'Private note',
      source: 'manual',
      by: null,
    });
    registerGrants(
      new FakeGrants().grant('operator', 'engineer', { kind: 'project', id: projectId }),
    );
    const auth = { 'x-test-user': 'operator' };
    const found = await request(h.app)
      .get(`/api/work-items/${item.id}/change-requests/search`)
      .query({ customerId, scope: 'customer', q: 'Change' })
      .set(auth)
      .expect(200);
    expect(found.body.data).toMatchObject([{ id: mine.id }]);
    const read = await view(item.id).set(auth).expect(200);
    expect(read.body.data.changeRequests).toMatchObject([{ after: [] }]);
    expect(read.text).not.toContain(elsewhere.id);
    const refused = await request(h.app)
      .post(`/api/work-items/change-requests/${mine.id}/start`)
      .query({ customerId })
      .set(auth)
      .expect(409);
    expect(refused.body.error.code).toBe('NOT_READY');
    expect(refused.text).not.toContain(elsewhere.id);
  });

  it('hides an existing multi-project owner when its change request is visible', async () => {
    const other = otherRepository();
    const otherProject = h.store.repositories.get(other)?.projectId;
    const multi = await create({
      kind: 'epic',
      title: 'Private multi-project work',
      projectIds: [projectId, otherProject],
    });
    const visible = await create({ kind: 'request' });
    const mine = await seedChangeRequest(h, { title: 'Shared project change' });
    await link(multi.id, { changeRequestId: mine.id, updatedAt: multi.updatedAt }).expect(200);
    registerGrants(
      new FakeGrants().grant('operator', 'engineer', { kind: 'project', id: projectId }),
    );
    const auth = { 'x-test-user': 'operator' };
    const found = await request(h.app)
      .get(`/api/work-items/${visible.id}/change-requests/search`)
      .query({ customerId, q: 'Shared' })
      .set(auth)
      .expect(200);
    expect(found.body.data).toMatchObject([{ id: mine.id, workItem: null }]);
    const refused = await link(visible.id, {
      changeRequestId: mine.id,
      updatedAt: visible.updatedAt,
    })
      .set(auth)
      .expect(409);
    expect(refused.body.error.code).toBe('ALREADY_LINKED');
    expect(refused.text).not.toContain(multi.id);
    expect(refused.text).not.toContain(multi.displayNumber);
    expect(refused.text).not.toContain('Private multi-project work');
    const blocked = await request(h.app)
      .post(`/api/change-requests/${mine.id}/start`)
      .set(auth)
      .expect(409);
    expect(blocked.body.error.code).toBe('NOT_READY');
    expect(blocked.text).not.toContain(multi.id);
  });

  it('answers the work item of a CR, and null for a CR with none', async () => {
    const rq = await create({ kind: 'request', title: 'Reopen' });
    const cr = await seedChangeRequest(h);
    await link(rq.id, { changeRequestId: cr.id, updatedAt: rq.updatedAt });
    const res = await request(h.app).get(`/api/work-items/by-change-request/${cr.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      id: rq.id,
      customerId,
      kind: 'request',
      number: 1,
      displayNumber: 'RQ-1',
      title: 'Reopen',
      status: 'in_progress',
    });
    const none = await request(h.app).get(`/api/work-items/by-change-request/${randomUUID()}`);
    expect(none.body).toEqual({ data: null });
  });

  it('answers the work items of 500 CRs from one read', async () => {
    const rq = await create({ kind: 'request' });
    const cr = await seedChangeRequest(h);
    await link(rq.id, { changeRequestId: cr.id, updatedAt: rq.updatedAt });
    const ids = [cr.id, ...Array.from({ length: 499 }, () => randomUUID())];
    const reads = vi.spyOn(h.workItems, 'workItemsOfChangeRequests');
    const res = await request(h.app).post('/api/work-items/by-change-requests').send({ ids });
    expect(res.status).toBe(200);
    expect(reads).toHaveBeenCalledTimes(1);
    const found = res.body.data as Record<string, unknown>;
    expect(Object.keys(found)).toEqual([cr.id]);
    expect(found[cr.id]).toMatchObject({ id: rq.id, displayNumber: 'RQ-1' });

    const get = await request(h.app).get(
      `/api/work-items/by-change-requests?ids=${cr.id},${randomUUID()}`,
    );
    expect(get.status).toBe(200);
    expect(Object.keys(get.body.data as Record<string, unknown>)).toEqual([cr.id]);

    const tooMany = await request(h.app)
      .post('/api/work-items/by-change-requests')
      .send({ ids: [...ids, randomUUID()] });
    expect(tooMany.status).toBe(400);
  });
});
