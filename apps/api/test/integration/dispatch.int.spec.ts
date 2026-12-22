import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';

// The Dispatcher over HTTP (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c and 8),
// against the fakes: `GET /api/dispatch` for a customer with a landed commit, an overlap and a
// ready draft, another customer's work never seen; `POST /dismiss` hides a finding and the report
// counts it; `PUT /settings` switched on starts a ready draft through the chain as
// `system:dispatcher`, its note in `requirements.md`, and logs it, switched off starts nothing;
// `GET /change-requests/:id/check?fresh=1` fetches first; a `dispatch` work signal on each change.

import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requirementsPathRel } from '../../src/change-requests/core/deliverables/index.js';
import { CARRIED_HEADING } from '../../src/change-requests/core/pipeline/carried-section.js';
import { impactJobInputOf } from '../../src/dispatch/core/impact-jobs/ImpactJobService.js';
import { NextToRunService } from '../../src/dispatch/core/NextToRunService.js';
import { FakeActionHistory } from '../../src/dispatch/core/ports/__fakes__/FakeActionHistory.js';
import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import {
  DISPATCH_DECISION,
  DISPATCH_MAX_IMPLEMENTING,
} from '../../src/platform/core/domain/settings/dispatcher.js';
import { arriveFakeStop, setFakeStop } from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { CODE_MAP } from '../_helpers/dispatch.js';
import { installCrFixture } from '../_helpers/projected-cr-fixture.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId, repositoryId } = TEST_IDS;
const auth = { 'x-test-user': 'auth0|ops' };
// Well after every change request here was written: a commit lands after its basis.
const later = () => new Date(Date.now() + 60_000);

describe('/api/dispatch — the Dispatcher (stage 4, 7c and 8)', () => {
  let h: TestHarness;

  const workItem = async (kind: string) => {
    const res = await request(h.app)
      .post('/api/work-items')
      .set(auth)
      .send({
        clientId,
        customerId,
        kind,
        title: `A ${kind}`,
        description: 'Something',
        projectIds: [projectId],
        ...(kind === 'bug' && { expected: 'It works' }),
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as { id: string; displayNumber: string };
  };

  // A change request of the test repository, linked to a work item, declaring functional areas.
  const linkedCr = async (
    workItemId: string,
    declared: string[],
    input: Parameters<typeof seedChangeRequest>[1] = {},
  ) => {
    const cr = await seedChangeRequest(h, { title: `Declares ${declared.join(', ')}`, ...input });
    const row = h.store.changeRequests.get(cr.id);
    if (row === undefined) throw new Error('no CR');
    h.store.changeRequests.set(cr.id, {
      ...row,
      metadata: {
        ...row.metadata,
        areas: declared.map((area, i) => ({ area, role: i === 0 ? 'primary' : 'touched' })),
      },
    });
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

  const report = async (customer: string = customerId) => {
    h.dispatch.invalidate(customer);
    const res = await request(h.app).get('/api/dispatch').query({ customerId: customer }).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as {
      customerId: string;
      acts: boolean;
      next: Record<string, unknown>[];
      outOfDate: Record<string, unknown>[];
      overlaps: Record<string, unknown>[];
      dismissed: number;
      acted: Record<string, unknown>[];
      judged: { today: number; max: number };
      offers?: Record<string, { kind: string; mode: string; href?: string }[]>;
    };
  };

  // Explicitly checkpoint the scenario's declared stop/control transition.
  function projectControlFixture(crId: string): void {
    const cr = h.store.changeRequests.get(crId);
    if (cr === undefined) throw new Error('no CR');
    installCrFixture(h.store, {
      crId,
      status: cr.status,
      definition: h.store.crDefinitions.get(crId),
      updatedAt: cr.updatedAt,
      stop: {
        stopAfter: cr.stopAfter ?? null,
        stoppedAt: cr.stoppedAt ?? null,
        releasedBy: cr.releasedBy ?? null,
        releasedAt: cr.releasedAt ?? null,
      },
    });
  }

  const setActs = (acts: boolean) =>
    request(h.app).put('/api/dispatch/settings').set(auth).send({ customerId, acts });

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

  // Another customer with a repository and a ready draft of its own.
  async function otherCustomersDraft(): Promise<string> {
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
    h.baseMoves.addRepository(repo, { at: new Date('2026-01-01T00:00:00.000Z') });
    return (await seedChangeRequest(h, { repositoryId: repo })).id;
  }

  beforeEach(async () => {
    h = buildTestApp();
    // The test repository's code map: payments with refunds under it, and ledger beside it.
    h.store.branchFiles.set(`${repositoryId}:develop`, new Map(CODE_MAP));
    const map = await getFunctionalAreaStore().get(repositoryId);
    if (map === null) throw new Error('no code map');
    h.baseMoves.addRepository(repositoryId, {
      index: map.index,
      at: new Date('2026-01-01T00:00:00.000Z'),
    });
  });

  afterEach(() => {
    resetAllPorts();
  });

  describe('GET /api/dispatch', () => {
    it('reports what landed, what overlaps and what runs next, for this customer only', async () => {
      const bug = await workItem('bug');
      const request_ = await workItem('request');
      const epic = await workItem('epic');
      // Implementing: one still designing holds nothing (`placeOf`).
      const running = await linkedCr(bug.id, ['payments', 'ledger'], { status: 'implementation' });
      const overlapping = await linkedCr(request_.id, ['refunds']);
      const ready = await linkedCr(epic.id, []);
      const theirs = await otherCustomersDraft();
      // A push outside Rogo, in ledger: the running one declared it; nothing else did.
      const pushed = h.baseMoves.land(repositoryId, ['ledger/post.ts'], later(), 'Post twice');
      await h.baseMoves.refresh(repositoryId);

      const data = await report();
      expect(data).toMatchObject({
        customerId,
        acts: false,
        dismissed: 0,
        acted: [],
        judged: { today: 0, max: 50 },
      });
      expect(data.outOfDate).toEqual([
        expect.objectContaining({
          kind: 'landed',
          key: `landed:${running.id}:${pushed}`,
          changeRequest: expect.objectContaining({ id: running.id, started: true }),
          basis: expect.objectContaining({ kind: 'time' }),
          landed: [
            expect.objectContaining({
              sha: pushed,
              subject: 'Post twice',
              changeRequest: null,
              functionalAreas: [{ functionalAreaId: 'ledger', files: 1 }],
            }),
          ],
          // A read never asks the model: it waits for the loop.
          judgement: expect.objectContaining({ status: 'pending' }),
          proposes: expect.objectContaining({ kind: 'redo', changeRequestId: running.id }),
        }),
      ]);
      expect(data.overlaps).toEqual([
        expect.objectContaining({
          a: expect.objectContaining({ id: running.id }),
          b: expect.objectContaining({ id: overlapping.id }),
          repositoryId,
          functionalAreas: [{ a: 'payments', b: 'refunds' }],
          strength: 'declared',
          proposes: {
            kind: 'order',
            workItemDisplay: request_.displayNumber,
            laterChangeRequestId: overlapping.id,
            earlierChangeRequestId: running.id,
          },
        }),
      ]);
      expect(data.next).toEqual([
        expect.objectContaining({
          kind: 'ready',
          changeRequest: expect.objectContaining({ id: ready.id }),
          held: 'switched_off',
          proposes: {
            kind: 'start',
            changeRequestId: ready.id,
            workItemId: expect.any(String),
          },
        }),
        // It meets running work, but with a stop point its start only designs: it may start, and
        // the overlap is said beside it (it waits at its release instead).
        expect.objectContaining({
          kind: 'ready_overlaps',
          changeRequest: expect.objectContaining({ id: overlapping.id }),
          with: expect.objectContaining({ id: running.id }),
          functionalAreas: ['refunds'],
          proposes: expect.objectContaining({ kind: 'start' }),
        }),
      ]);
      // What each finding offers is built from what it proposes (_plans/next-actions.md 8.1): its
      // only buttons; Next is never dismissed, every other finding offers it last.
      const offers = new Map(Object.entries(data.offers ?? {}));
      const kindsOf = (key: string) => (offers.get(key) ?? []).map((offer) => offer.kind);
      expect(kindsOf(`next:${ready.id}`)).toEqual(['start']);
      expect(kindsOf(`next:${overlapping.id}`)).toEqual(['start']);
      const [order] = offers.get(String(data.overlaps[0]?.['key'])) ?? [];
      expect(order).toMatchObject({
        kind: 'order',
        mode: 'navigate',
        href: `/work-items?item=${request_.displayNumber}&act=order&cr=${overlapping.id}&after=${running.id}`,
      });
      expect(JSON.stringify(data)).not.toContain(theirs);
      // Theirs is theirs.
      const other = await report(
        [...h.store.customers.values()].find((c) => c.name === 'Another')?.id ?? '',
      );
      expect(other.next).toMatchObject([{ changeRequest: { id: theirs } }]);
      expect(JSON.stringify(other)).not.toContain(running.id);
      // Nothing was judged or started by the read.
      expect(h.model.requests).toEqual([]);
      expect(h.dispatchStore.judgements).toEqual([]);
    });

    it('refuses a customer id that is not one', async () => {
      const res = await request(h.app).get('/api/dispatch').query({ customerId: 'nope' }).set(auth);
      expect(res.status).toBe(400);
    });
  });

  describe('POST /api/dispatch/dismiss', () => {
    it('hides the finding until its facts change, counts it, and signals the room', async () => {
      const bug = await workItem('bug');
      const running = await linkedCr(bug.id, ['ledger'], { status: 'design' });
      const first = h.baseMoves.land(repositoryId, ['ledger/post.ts'], later());
      await h.baseMoves.refresh(repositoryId);
      const key = `landed:${running.id}:${first}`;
      expect((await report()).outOfDate).toMatchObject([{ key }]);

      const res = await request(h.app)
        .post('/api/dispatch/dismiss')
        .set(auth)
        .send({ customerId, findingKey: key });
      expect(res.status).toBe(204);
      const hidden = await report();
      expect(hidden.outOfDate).toEqual([]);
      expect(hidden.dismissed).toBe(1);
      expect(h.workSignal.of('dispatch', customerId)).toHaveLength(1);

      // A new commit in its functional area is a new head: back.
      const second = h.baseMoves.land(repositoryId, ['ledger/close.ts'], later());
      await h.baseMoves.refresh(repositoryId);
      const back = await report();
      expect(back.outOfDate).toMatchObject([{ key: `landed:${running.id}:${second}` }]);
      expect(back.dismissed).toBe(0);

      const bad = await request(h.app)
        .post('/api/dispatch/dismiss')
        .set(auth)
        .send({ customerId, findingKey: '' });
      expect(bad.status).toBe(400);
    });
  });

  describe('PUT /api/dispatch/settings', () => {
    it('switched off, starts nothing; switched on, starts a ready draft with its note, and logs it', async () => {
      const bug = await workItem('bug');
      const epic = await workItem('epic');
      const fix = await linkedCr(bug.id, ['ledger'], {
        title: 'Fix the posting',
        status: 'design',
      });
      const next = await linkedCr(epic.id, [], { requirements: '# Audit\n\nAudit the postings.' });
      const put = await request(h.app)
        .put(`/api/work-items/change-requests/${next.id}/after/${fix.id}`)
        .set(auth)
        .send({ customerId, note: 'Read what the fix changed' });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      await setCrFixtureStatus(h.store, fix.id, 'completed');

      const off = await setActs(false);
      expect(off.status, JSON.stringify(off.body)).toBe(200);
      expect(off.body.data).toMatchObject({ acts: false });
      await h.dispatch.evaluate(customerId);
      expect(h.store.startedWorkflows.size).toBe(0);
      expect(h.store.changeRequests.get(next.id)?.startedBy).toBeNull();

      const on = await setActs(true);
      expect(on.status, JSON.stringify(on.body)).toBe(200);
      expect(on.body.data).toMatchObject({ acts: true });
      // The start is logged once it returned: the branch is cut and the brief written.
      await vi.waitFor(() => {
        expect(h.dispatchStore.actions.some((a) => a.kind === 'start')).toBe(true);
      });
      expect(h.store.changeRequests.get(next.id)?.startedBy).toBe('system:dispatcher');
      const brief = requirementsOf(next.id);
      expect(brief?.startsWith('# Audit\n\nAudit the postings.')).toBe(true);
      expect(brief).toContain(CARRIED_HEADING);
      expect(brief).toContain(`- From CR-${String(fix.number)}: Read what the fix changed`);

      expect(h.dispatchStore.actions.map((a) => [a.kind, a.outcome, a.by])).toEqual([
        ['switched_off', 'done', 'auth0|ops'],
        ['switched_on', 'done', 'auth0|ops'],
        ['start', 'done', 'system:dispatcher'],
      ]);
      expect(h.dispatchStore.actions.at(-1)).toMatchObject({
        changeRequestId: next.id,
        workItemId: epic.id,
      });
      const data = await report();
      expect(data.acted).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'start',
            changeRequest: { id: next.id, displayNumber: `CR-${String(next.number)}` },
            by: 'system:dispatcher',
          }),
        ]),
      );
      // Off, on, and the start: each told the customer's room.
      expect(h.workSignal.of('dispatch', customerId).length).toBeGreaterThanOrEqual(3);
      // Nothing else was started.
      expect(h.store.changeRequests.get(fix.id)?.startedBy ?? null).toBeNull();
    });
  });

  describe('GET /api/dispatch/change-requests/:id/check', () => {
    it('fetches its repository first on a fresh read, and answers the finding and when it fetched', async () => {
      const bug = await workItem('bug');
      const running = await linkedCr(bug.id, ['payments'], { status: 'design' });
      const refresh = vi.spyOn(h.baseMoves, 'refresh');
      // Pushed, not fetched yet.
      const pushed = h.baseMoves.land(repositoryId, ['payments/refunds/partial.ts'], later());

      const stale = await request(h.app)
        .get(`/api/dispatch/change-requests/${running.id}/check`)
        .set(auth);
      expect(stale.status, JSON.stringify(stale.body)).toBe(200);
      expect(stale.body.data).toEqual({
        changeRequestId: running.id,
        customerId,
        fetchedAt: null,
        finding: null,
      });
      expect(refresh).not.toHaveBeenCalled();

      const fresh = await request(h.app)
        .get(`/api/dispatch/change-requests/${running.id}/check`)
        .query({ fresh: '1' })
        .set(auth);
      expect(fresh.status, JSON.stringify(fresh.body)).toBe(200);
      expect(refresh).toHaveBeenCalledWith(repositoryId, 5000);
      expect(fresh.body.data).toMatchObject({
        changeRequestId: running.id,
        fetchedAt: expect.any(String),
        finding: {
          kind: 'landed',
          key: `landed:${running.id}:${pushed}`,
          landed: [{ sha: pushed, functionalAreas: [{ functionalAreaId: 'refunds', files: 1 }] }],
        },
      });

      const unknown = await request(h.app)
        .get(`/api/dispatch/change-requests/${randomUUID()}/check`)
        .set(auth);
      expect(unknown.status).toBe(404);
    });
  });

  // _plans/mvp-rework/10-cr-orchestration.md, act 4 and the stop point's redo, over the fakes: with
  // the stop point on, a pass releases the longest waiting of two that overlap (one at a time, the
  // cap of 1); once the first is out of the way and something landed in the second's areas, judged
  // to affect its detailed design, `next_to_run` redoes that step with the judgement's note (act 5
  // is its since _plans/dispatcher-keeps-work-moving.md 6.7: the pass alone no longer redoes, and
  // this harness's pass does not call it, so the spec calls it as the pass does, after accepted worker advice arrives); redone and current, the next pass releases it.
  describe('the stop point: release and design redo', () => {
    const ARRIVED_FIRST = new Date('2026-10-18T09:00:00.000Z');
    const ARRIVED_SECOND = new Date('2026-10-18T10:00:00.000Z');

    // A change request waiting at its stop point, declaring these functional areas.
    async function waiting(declared: string[], stoppedAt: Date) {
      const item = await workItem('request');
      const cr = await linkedCr(item.id, declared, { status: 'paused' });
      const row = h.store.changeRequests.get(cr.id);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(cr.id, {
        ...row,
        startedBy: 'auth0|ops',
        releasedBy: null,
        releasedAt: null,
      });
      // Its start's stop and its arrival, through the CR store (one-cr-store 7.5, 7.6).
      setFakeStop(h.store, cr.id, `stop-set:${cr.id}:g0:detailed_design`, 'detailed_design');
      arriveFakeStop(h.store, cr.id, stoppedAt);
      projectControlFixture(cr.id);
      return cr;
    }

    // The `hold` release policy: a held draft reads `ready` held by overlap, and a release waits
    // for none of the scores the `degree` default asks for.
    it('releases one of two that overlap, redoes the other’s design once what landed affects it, then releases it', async () => {
      await h.settings.override(DISPATCH_DECISION, 'hold');
      await h.settings.override(DISPATCH_MAX_IMPLEMENTING, 1, {
        level: 'repository',
        id: repositoryId,
      });
      const put = await request(h.app)
        .put('/api/settings/dispatcher.stopAfter')
        .set(auth)
        .send({ scope: { level: 'repository', id: repositoryId }, value: 'detailed_design' });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      const first = await waiting(['payments'], ARRIVED_FIRST);
      const second = await waiting(['refunds'], ARRIVED_SECOND);
      // The control's release claims it, as the release admission does.
      const release = h.dispatcherControl.release.bind(h.dispatcherControl);
      vi.spyOn(h.dispatcherControl, 'release').mockImplementation(async (id, by, options) => {
        const sent = await release(id, by, options);
        const row = h.store.changeRequests.get(id);
        if (row !== undefined) {
          h.store.changeRequests.set(id, { ...row, releasedBy: by, releasedAt: new Date() });
          projectControlFixture(id);
        }
        return sent;
      });
      expect((await setActs(true)).status).toBe(200);
      await h.dispatch.evaluate(customerId);
      // The longest waiting; the second meets it once it implements, and the cap is 1.
      expect(h.dispatcherControl.releases.map((r) => r.changeRequestId)).toEqual([first.id]);
      expect(h.dispatcherControl.releases[0]?.options).toEqual({ maxImplementing: 1 });
      // The control's release went through: the first left its stop and implements.
      const firstRow = h.store.changeRequests.get(first.id);
      if (firstRow === undefined) throw new Error('no CR');
      h.store.changeRequests.set(first.id, {
        ...firstRow,
        status: 'implementation',
        stoppedAt: null,
        releasedBy: 'system:dispatcher',
        releasedAt: new Date(),
      });
      projectControlFixture(first.id);
      await h.dispatch.evaluate(customerId);
      expect(h.dispatcherControl.releases).toHaveLength(1);
      expect((await report()).next).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'ready_to_build',
            changeRequest: expect.objectContaining({ id: second.id }),
            held: 'overlap',
          }),
        ]),
      );

      // The first ends; something lands in refunds after the second's basis.
      h.store.changeRequests.set(first.id, {
        ...(h.store.changeRequests.get(first.id) ?? firstRow),
        status: 'cancelled',
      });
      projectControlFixture(first.id);
      // The API enqueues/reads; the background worker's accepted result arrives separately.
      const head = h.baseMoves.land(
        repositoryId,
        ['payments/refunds/rule.ts'],
        later(),
        'Refund rule',
      );
      await h.baseMoves.refresh(repositoryId);
      await h.dispatch.evaluate(customerId);
      expect(h.model.requests).toHaveLength(0);
      const { facts } = await h.dispatch.factsOf(customerId, EVERYONE);
      const subject = facts.changeRequests.find((cr) => cr.ref.id === second.id);
      if (subject === undefined) throw new Error('Missing waiting change request');
      const impact = impactJobInputOf(facts, subject);
      if (impact === null) throw new Error('Missing selected impact fixture');
      // This HTTP control fixture supplies persisted advice through its fake store. Worker,
      // evidence traversal and atomic job publication have their own shared contracts.
      await h.dispatchStore.saveJudgement({
        customerId,
        changeRequestId: second.id,
        sinceKey: impact.sinceKey,
        headSha: impact.headSha,
        sourceVersion: impact.sourceVersion,
        verdict: 'affects',
        reason: 'The refund rule changed under its design.',
        redo: 'detailed_design',
        note: 'Read the new refund rule.',
        askId: null,
      });
      // A model completion does not redo work itself.
      expect(h.dispatcherControl.redos).toEqual([]);
      // `next_to_run`, as the pass calls it: under the pass's lock, acting on its facts.
      const nextToRun = new NextToRunService({
        facts: (id) => h.dispatch.factsAndHeld(id, EVERYONE),
        store: h.dispatchStore,
        history: new FakeActionHistory(),
        control: h.dispatcherControl,
        starter: getWorkItemChangeRequests(),
        withActingLock: (_id, act) => act(),
        customerOf: () => Promise.resolve(customerId),
        maxRedos: 2,
        now: () => new Date(),
      });
      const runNext = () =>
        nextToRun.runLocked(customerId, { mode: 'act', by: 'system:dispatcher' }, EVERYONE);
      expect((await runNext()).acted).toMatchObject({ action: 'redo', outcome: 'done' });
      expect(h.dispatcherControl.redos).toEqual([
        {
          changeRequestId: second.id,
          step: 'detailed_design',
          by: 'system:dispatcher',
          note: 'Read the new refund rule.',
        },
      ]);
      expect(h.dispatcherControl.releases).toHaveLength(1);
      const redoRow = (await h.dispatchStore.actionsSince(customerId, new Date(0))).find(
        (a) => a.kind === 'redo',
      );
      expect(redoRow).toMatchObject({ outcome: 'done', changeRequestId: second.id });
      expect(redoRow?.reason?.startsWith(`redo:detailed_design:${head}`)).toBe(true);
      // A second pass on the same head redoes nothing more.
      await h.dispatch.evaluate(customerId);
      await runNext();
      expect(h.dispatcherControl.redos).toHaveLength(1);

      // The redo took main in (its base moved past what landed) and the run came back to its stop.
      const secondRow = h.store.changeRequests.get(second.id);
      if (secondRow === undefined) throw new Error('no CR');
      h.store.changeRequests.set(second.id, {
        ...secondRow,
        baseSha: head,
        stoppedAt: new Date(ARRIVED_SECOND.getTime() + 60_000),
      });
      projectControlFixture(second.id);
      await h.dispatch.evaluate(customerId);
      expect(h.dispatcherControl.releases.map((r) => r.changeRequestId)).toEqual([
        first.id,
        second.id,
      ]);
    });
  });
});
