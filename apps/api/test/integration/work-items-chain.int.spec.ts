import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// The chain over HTTP (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a), against the
// fakes: a change request after any other of the customer, with a note, and a work item after
// another (PUT, GET `/:id/order` with readiness, DELETE); each refusal the service owns
// (NOT_A_DRAFT, OUTSIDE_CUSTOMER, NOT_LINKED) and the store's ORDER_CYCLE; the start through
// the chain (`POST /api/work-items/change-requests/:crId/start`: 202, NOT_READY, Start
// anyway), carrying the note into `requirements.md`; and the old
// `POST /api/change-requests/:id/start`, which delegates to it for a draft with a work item.

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { requirementsPathRel } from '../../src/change-requests/core/deliverables/index.js';
import { CARRIED_HEADING } from '../../src/change-requests/core/pipeline/carried-section.js';
import { DISPATCH_DECISION } from '../../src/platform/core/domain/settings/dispatcher.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { getWorkItemReader } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;

const auth = { 'x-test-user': 'auth0|writer' };

interface Seeded {
  id: string;
  number: number;
  repositoryId: string;
}

describe('/api/work-items — the chain (stage 4, 7a)', () => {
  let h: TestHarness;

  const create = async (body: Record<string, unknown>) => {
    const res = await request(h.app)
      .post('/api/work-items')
      .set(auth)
      .send({
        clientId,
        customerId,
        title: 'A work item',
        description: 'Something',
        projectIds: [projectId],
        ...body,
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as { id: string; displayNumber: string; number: number };
  };

  // A CR of the customer's repository, linked by hand to the work item.
  const linkedCr = async (
    workItemId: string,
    input: Parameters<typeof seedChangeRequest>[1] = {},
  ): Promise<Seeded> => {
    const cr = await seedChangeRequest(h, input);
    await getWorkItemChangeRequests().link(
      workItemId,
      {
        changeRequestId: cr.id,
        repositoryId: cr.repositoryId,
        covers: [],
        after: [],
        source: MANUAL_SOURCE,
      },
      EVERYONE,
    );
    return cr;
  };

  const putAfter = (crId: string, afterId: string, note: string | null = null) =>
    request(h.app)
      .put(`/api/work-items/change-requests/${crId}/after/${afterId}`)
      .set(auth)
      .send({ customerId, note });

  const deleteAfter = (crId: string, afterId: string) =>
    request(h.app)
      .delete(`/api/work-items/change-requests/${crId}/after/${afterId}?customerId=${customerId}`)
      .set(auth);

  const putItemAfter = (id: string, afterId: string, note: string | null = null) =>
    request(h.app)
      .put(`/api/work-items/${id}/after/${afterId}`)
      .set(auth)
      .send({ customerId, note });

  const order = async (workItemId: string) => {
    const res = await request(h.app)
      .get(`/api/work-items/${workItemId}/order?customerId=${customerId}`)
      .set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as {
      changeRequests: {
        changeRequestId: string;
        comesAfter: Record<string, unknown>[];
        comesBefore: Record<string, unknown>[];
        readiness: Record<string, unknown>;
      }[];
      comesAfter: Record<string, unknown>[];
      comesBefore: Record<string, unknown>[];
    };
  };

  const start = (crId: string, query = '') =>
    request(h.app)
      .post(`/api/work-items/change-requests/${crId}/start?customerId=${customerId}${query}`)
      .set(auth);

  // The brief the CR's branch holds, as its start wrote it.
  // The brief the start wrote: in the store and in the worktree alike, and never committed
  // (_plans/cr-lands-as-one-commit.md D5).
  function requirementsOf(crId: string): string | undefined {
    const cr = h.store.changeRequests.get(crId);
    if (cr === undefined) throw new Error(`no CR ${crId}`);
    const path = requirementsPathRel(cr.crNumber, cr.slug);
    const tree = h.store.worktrees.get(worktreeKey(cr.repositoryId, cr.id));
    const written = tree?.files.get(path);
    expect(h.store.producedDocuments.get(`${cr.id}:${path}`)?.content).toBe(written);
    expect(tree?.committedContent.get(path)).toBeUndefined();
    return written;
  }

  // A repository of another customer.
  function otherCustomersRepository(): string {
    const now = new Date();
    const base = {
      description: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    const customer = randomUUID();
    const product = randomUUID();
    const project = randomUUID();
    const repo = randomUUID();
    h.store.customers.set(customer, { ...base, id: customer, clientId, name: 'Another' });
    h.store.products.set(product, { ...base, id: product, customerId: customer, name: 'P' });
    h.store.projects.set(project, { ...base, id: project, productId: product, name: 'Q' });
    h.store.repositories.set(repo, {
      ...base,
      id: repo,
      projectId: project,
      name: 'Theirs',
      repoUrl: 'https://example.com/theirs.git',
      defaultBranch: 'main',
      clonePath: null,
    });
    return repo;
  }

  // The chain's refusals hold under the `hold` release policy; under `degree` (the default) a
  // waiting draft starts (the WorkItemChangeRequests contract).
  beforeEach(async () => {
    h = buildTestApp();
    await h.settings.override(DISPATCH_DECISION, 'hold');
  });

  afterEach(() => {
    resetAllPorts();
  });

  describe('a change request after another', () => {
    it('adds one with a note, shows it with readiness from both ends, edits the note, removes it', async () => {
      const bug = await create({ kind: 'bug', expected: 'It logs in' });
      const epic = await create({ kind: 'epic' });
      const fix = await linkedCr(bug.id, { title: 'Fix the login', status: 'design' });
      const next = await linkedCr(epic.id, { title: 'Audit the login' });

      const put = await putAfter(next.id, fix.id, 'Read what the fix changed');
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      // It answers with the later one's work item's order.
      const [row] = put.body.data.changeRequests as Awaited<
        ReturnType<typeof order>
      >['changeRequests'];
      expect(row).toMatchObject({
        changeRequestId: next.id,
        comesAfter: [
          {
            changeRequest: { id: fix.id, displayNumber: `CR-${String(fix.number)}` },
            workItem: { id: bug.id, displayNumber: bug.displayNumber },
            note: 'Read what the fix changed',
            source: 'manual',
            createdBy: 'auth0|writer',
          },
        ],
        comesBefore: [],
        readiness: {
          kind: 'waits',
          on: [
            {
              kind: 'change_request',
              id: fix.id,
              displayNumber: `CR-${String(fix.number)}`,
              status: 'design',
            },
          ],
        },
      });

      // Seen from the earlier one's work item.
      const fromBug = await order(bug.id);
      expect(fromBug.changeRequests).toMatchObject([
        {
          changeRequestId: fix.id,
          comesAfter: [],
          comesBefore: [
            {
              changeRequest: { id: next.id },
              workItem: { id: epic.id, displayNumber: epic.displayNumber },
              note: 'Read what the fix changed',
            },
          ],
        },
      ]);

      const edited = await putAfter(next.id, fix.id, 'Read the fix, then adapt');
      expect(edited.status).toBe(200);
      expect((await order(epic.id)).changeRequests[0]?.comesAfter).toMatchObject([
        { note: 'Read the fix, then adapt', createdBy: 'auth0|writer' },
      ]);

      const removed = await deleteAfter(next.id, fix.id);
      expect(removed.status).toBe(204);
      const after = (await order(epic.id)).changeRequests[0];
      expect(after?.comesAfter).toEqual([]);
      expect(after?.readiness).toMatchObject({ kind: 'ready' });
      const again = await deleteAfter(next.id, fix.id);
      expect(again.status).toBe(404);
    });

    it('409 NOT_A_DRAFT: a started one, or a draft someone claimed', async () => {
      const epic = await create({ kind: 'epic' });
      const bug = await create({ kind: 'bug', expected: 'x' });
      const earlier = await linkedCr(bug.id);
      const running = await linkedCr(epic.id, { status: 'design' });
      const claimed = await linkedCr(epic.id);
      const row = h.store.changeRequests.get(claimed.id);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(claimed.id, { ...row, startedBy: 'system:dispatcher' });
      for (const later of [running, claimed]) {
        const res = await putAfter(later.id, earlier.id);
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('NOT_A_DRAFT');
        const del = await deleteAfter(later.id, earlier.id);
        expect(del.status).toBe(409);
        expect(del.body.error.code).toBe('NOT_A_DRAFT');
      }
    });

    it("409 OUTSIDE_CUSTOMER: a change request of another customer's repository", async () => {
      const epic = await create({ kind: 'epic' });
      const mine = await linkedCr(epic.id);
      const theirs = await seedChangeRequest(h, { repositoryId: otherCustomersRepository() });
      const res = await putAfter(mine.id, theirs.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('OUTSIDE_CUSTOMER');
      expect(res.body.error.message).toContain(`CR-${String(theirs.number)}`);
      const other = await putAfter(theirs.id, mine.id);
      expect(other.body.error.code).toBe('OUTSIDE_CUSTOMER');
    });

    it('409 NOT_LINKED: the later one has no work item; 404 for one that does not exist', async () => {
      const epic = await create({ kind: 'epic' });
      const linked = await linkedCr(epic.id);
      const loose = await seedChangeRequest(h);
      const res = await putAfter(loose.id, linked.id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('NOT_LINKED');
      // The earlier one needs none.
      expect((await putAfter(linked.id, loose.id)).status).toBe(200);
      expect((await putAfter(linked.id, randomUUID())).status).toBe(404);
    });

    it('409 ORDER_CYCLE: after itself, back round, or through a work item order', async () => {
      const a = await create({ kind: 'request' });
      const b = await create({ kind: 'bug', expected: 'x' });
      const ca = await linkedCr(a.id);
      const cb = await linkedCr(b.id);
      const self = await putAfter(ca.id, ca.id);
      expect(self.status).toBe(409);
      expect(self.body.error.code).toBe('ORDER_CYCLE');
      expect((await putItemAfter(b.id, a.id)).status).toBe(200);
      const round = await putAfter(ca.id, cb.id);
      expect(round.status).toBe(409);
      expect(round.body.error.code).toBe('ORDER_CYCLE');
      expect((await order(a.id)).changeRequests[0]?.comesAfter).toEqual([]);
    });
  });

  describe('a work item after another', () => {
    it('adds one with a note, shows it from both ends, reads it into readiness, removes it', async () => {
      const bug = await create({ kind: 'bug', expected: 'x' });
      const epic = await create({ kind: 'epic' });
      const fix = await linkedCr(bug.id, { status: 'implementation' });
      const first = await linkedCr(epic.id);

      const put = await putItemAfter(epic.id, bug.id, 'After the login is fixed');
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      expect(put.body.data.comesAfter).toMatchObject([
        {
          workItem: { id: bug.id, displayNumber: bug.displayNumber },
          note: 'After the login is fixed',
          createdBy: 'auth0|writer',
        },
      ]);
      // Its first change request waits on the earlier work item's.
      expect(put.body.data.changeRequests).toMatchObject([
        {
          changeRequestId: first.id,
          comesAfter: [],
          readiness: { kind: 'waits', on: [{ kind: 'change_request', id: fix.id }] },
        },
      ]);
      expect((await order(bug.id)).comesBefore).toMatchObject([
        { workItem: { id: epic.id }, note: 'After the login is fixed' },
      ]);

      const removed = await request(h.app)
        .delete(`/api/work-items/${epic.id}/after/${bug.id}?customerId=${customerId}`)
        .set(auth);
      expect(removed.status).toBe(204);
      const view = await order(epic.id);
      expect(view.comesAfter).toEqual([]);
      expect(view.changeRequests[0]?.readiness).toMatchObject({ kind: 'ready' });
    });

    it('waits on an earlier work item with no change request yet, by its number', async () => {
      const bug = await create({ kind: 'bug', expected: 'x' });
      const request_ = await create({ kind: 'request' });
      const draft = await linkedCr(request_.id);
      expect((await putItemAfter(request_.id, bug.id)).status).toBe(200);
      expect((await order(request_.id)).changeRequests[0]?.readiness).toEqual({
        kind: 'waits',
        on: [{ kind: 'work_item', id: bug.id, displayNumber: bug.displayNumber, status: 'todo' }],
      });
      const refused = await start(draft.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('NOT_READY');
      expect(refused.body.error.message).toContain(bug.displayNumber);
    });

    it('lists what each work item comes after, with whether its intake has run', async () => {
      const bug = await create({ kind: 'bug', expected: 'x' });
      const debt = await create({ kind: 'request' });
      const later = await create({ kind: 'request' });
      await linkedCr(debt.id);
      expect((await putItemAfter(later.id, bug.id)).status).toBe(200);
      expect((await putItemAfter(later.id, debt.id)).status).toBe(200);

      const list = await request(h.app).get(`/api/work-items?customerId=${customerId}`).set(auth);
      expect(list.status, JSON.stringify(list.body)).toBe(200);
      const rows = list.body.data as { id: string; comesAfter: unknown[] }[];
      const comesAfterOf = (id: string) => rows.find((row) => row.id === id)?.comesAfter;
      expect(comesAfterOf(later.id)).toEqual(
        expect.arrayContaining([
          { id: bug.id, displayNumber: bug.displayNumber, intaken: false },
          { id: debt.id, displayNumber: debt.displayNumber, intaken: true },
        ]),
      );
      expect(comesAfterOf(later.id)).toHaveLength(2);
      expect(comesAfterOf(bug.id)).toEqual([]);
    });

    it('reads the work around a work item for intake: what it comes after in full, the rest by line', async () => {
      const earlier = await create({ kind: 'request', title: 'Customers have a VAT number' });
      const later = await create({ kind: 'request', title: 'VAT on invoices' });
      const after = await create({ kind: 'request', title: 'VAT report' });
      const other = await create({ kind: 'bug', title: 'Address cut off', expected: 'x' });
      const cr = await linkedCr(earlier.id);
      expect((await putItemAfter(later.id, earlier.id)).status).toBe(200);
      expect((await putItemAfter(after.id, later.id)).status).toBe(200);

      const around = await getWorkItemReader().workAround(
        customerId,
        later.id,
        { openLimit: 10 },
        EVERYONE,
      );
      expect(around.comesAfter).toMatchObject([
        {
          id: earlier.id,
          title: 'Customers have a VAT number',
          sections: [{ text: 'Something' }],
          changeRequestIds: [cr.id],
        },
      ]);
      expect(around.comesBefore).toMatchObject([{ id: after.id, sections: [] }]);
      const open = around.openInProjects.map((item) => item.id);
      expect(open).toContain(other.id);
      expect(open).not.toContain(later.id);
      expect(open).not.toContain(earlier.id);
      expect(open).not.toContain(after.id);
      expect(
        (await getWorkItemReader().workAround(customerId, later.id, { openLimit: 0 }, EVERYONE))
          .openInProjects,
      ).toEqual([]);
    });

    it('refuses an Initiative, a cycle, an unknown work item, and deleting the earlier one', async () => {
      const initiative = await create({ kind: 'initiative', projectIds: [] });
      const a = await create({ kind: 'request' });
      const b = await create({ kind: 'bug', expected: 'x' });
      const onInitiative = await putItemAfter(a.id, initiative.id);
      expect(onInitiative.status).toBe(409);
      expect(onInitiative.body.error.code).toBe('NOT_A_SOURCE');
      expect((await putItemAfter(initiative.id, a.id)).body.error.code).toBe('NOT_A_SOURCE');
      expect((await putItemAfter(b.id, a.id)).status).toBe(200);
      const cycle = await putItemAfter(a.id, b.id);
      expect(cycle.status).toBe(409);
      expect(cycle.body.error.code).toBe('ORDER_CYCLE');
      expect((await putItemAfter(a.id, randomUUID())).status).toBe(404);

      const del = await request(h.app)
        .delete(`/api/work-items/${a.id}?customerId=${customerId}`)
        .set(auth);
      expect(del.status).toBe(409);
      expect(del.body.error.code).toBe('OTHERS_COME_AFTER');
      expect(del.body.error.details.after).toMatchObject([{ id: b.id }]);
    });
  });

  describe('POST /api/work-items/change-requests/:crId/start', () => {
    it('refuses NOT_READY while it waits; starts it once its turn came, carrying the note', async () => {
      const bug = await create({ kind: 'bug', expected: 'x' });
      const epic = await create({ kind: 'epic' });
      const fix = await linkedCr(bug.id, { title: 'Fix the login', status: 'design' });
      const next = await linkedCr(epic.id, { requirements: '# Audit\n\nAudit the login.' });
      expect((await putAfter(next.id, fix.id, 'Read what the fix changed')).status).toBe(200);

      const refused = await start(next.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('NOT_READY');
      expect(refused.body.error.details.readiness).toMatchObject({
        kind: 'waits',
        on: [{ id: fix.id }],
      });
      expect(h.store.startedWorkflows.size).toBe(0);
      expect(h.store.changeRequests.get(next.id)?.startedBy).toBeNull();

      await setCrFixtureStatus(h.store, fix.id, 'completed');
      const started = await start(next.id);
      expect(started.status, JSON.stringify(started.body)).toBe(202);
      expect(started.body.workflowId).toBe(`cr-${next.id}`);
      const cr = h.store.changeRequests.get(next.id);
      expect(cr?.startedBy).toBe('auth0|writer');
      expect(cr?.carried).toMatchObject([
        {
          from: { kind: 'change_request', id: fix.id, displayNumber: `CR-${String(fix.number)}` },
          note: 'Read what the fix changed',
          changeRequests: [{ title: 'Fix the login', sameRepository: true }],
        },
      ]);
      const brief = requirementsOf(next.id);
      expect(brief?.startsWith('# Audit\n\nAudit the login.')).toBe(true);
      expect(brief).toContain(CARRIED_HEADING);
      expect(brief).toContain(`- From CR-${String(fix.number)}: Read what the fix changed`);
    });

    it('refuses PREDECESSOR_ENDED after a failure, and starts it anyway when asked', async () => {
      const epic = await create({ kind: 'epic' });
      const failed = await linkedCr(epic.id, { status: 'failed' });
      const next = await linkedCr(epic.id);
      expect((await putAfter(next.id, failed.id)).status).toBe(200);
      const refused = await start(next.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('PREDECESSOR_ENDED');
      expect(refused.body.error.details.readiness).toMatchObject({
        kind: 'ended',
        by: [{ id: failed.id, status: 'failed' }],
      });
      const anyway = await start(next.id, '&anyway=true');
      expect(anyway.status, JSON.stringify(anyway.body)).toBe(202);
      expect(h.store.changeRequests.get(next.id)?.startedBy).toBe('auth0|writer');
      // Started once: again is refused.
      const again = await start(next.id, '&anyway=true');
      expect(again.status).toBe(409);
    });

    it("404 for a change request of another customer's work item, or with none", async () => {
      const epic = await create({ kind: 'epic' });
      const draft = await linkedCr(epic.id);
      const elsewhere = await request(h.app)
        .post(`/api/work-items/change-requests/${draft.id}/start?customerId=${randomUUID()}`)
        .set(auth);
      expect(elsewhere.status).toBe(404);
      const loose = await seedChangeRequest(h);
      expect((await start(loose.id)).status).toBe(404);
      expect(h.store.startedWorkflows.size).toBe(0);
    });
  });

  describe('POST /api/change-requests/:id/start, the old route', () => {
    it('sends a linked draft through the chain: NOT_READY while it waits, Start anyway in its body', async () => {
      const epic = await create({ kind: 'epic' });
      const first = await linkedCr(epic.id, { status: 'design' });
      const next = await linkedCr(epic.id);
      expect((await putAfter(next.id, first.id)).status).toBe(200);
      const old = (body?: Record<string, unknown>) => {
        const req = request(h.app).post(`/api/change-requests/${next.id}/start`).set(auth);
        return body === undefined ? req : req.send(body);
      };
      const waits = await old();
      expect(waits.status).toBe(409);
      expect(waits.body.error.code).toBe('NOT_READY');

      await setCrFixtureStatus(h.store, first.id, 'cancelled');
      const ended = await old();
      expect(ended.status).toBe(409);
      expect(ended.body.error.code).toBe('PREDECESSOR_ENDED');
      const anyway = await old({ anyway: true });
      expect(anyway.status, JSON.stringify(anyway.body)).toBe(202);
      expect(h.store.changeRequests.get(next.id)?.startedBy).toBe('auth0|writer');
    });

    it('starts a draft with no work item through the gateway, nothing carried', async () => {
      const loose = await seedChangeRequest(h, { requirements: 'Just this.' });
      const res = await request(h.app).post(`/api/change-requests/${loose.id}/start`).set(auth);
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      const cr = h.store.changeRequests.get(loose.id);
      expect(cr?.startedBy).toBe('auth0|writer');
      expect(cr?.carried).toEqual([]);
      expect(requirementsOf(loose.id)).toBe('Just this.');
    });
  });
});
