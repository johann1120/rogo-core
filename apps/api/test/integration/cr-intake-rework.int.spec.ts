import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// Reworking an Epic's plan over HTTP (_plans/initiatives-and-epics/detailed-design-stage4.md, 9b,
// "Tests" → Approve and The Dispatcher), against the fakes: a rework is started only on an Epic
// with a plan and a reason; the Null agent's rework keeps every change request; a person's
// rework restates one draft, drops another, adds two, keeps the started ones and says what
// changes for one — approved, the plan gains a version with `affected`, the restated draft is
// rewritten and its link moved to that version, the dropped one cancelled, the started ones
// untouched, and only the one named is `plan_moved`; a retried approval writes no second
// version. And a proposal whose `after` names a change request listed later keeps that order,
// a first intake's and a rework's alike.

import type { Proposal } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IntakeRefusedError } from '../../src/change-requests/core/cr-intake/errors.js';
import { getIntakeService } from '../../src/change-requests/core/cr-intake/IntakeService.js';
import {
  nullProposal,
  nullReworkProposal,
} from '../../src/change-requests/core/cr-intake/null-proposals.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { getWorkItemReader } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { getWorkItemsInFlight } from '../../src/work-tracking/core/ports/WorkItemsInFlight.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId, repositoryId } = TEST_IDS;
// The seeded interactive agent: `auto_session` on Claude Code.
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const REASON = 'Refunds go back to the card they were paid with, not to a credit note.';
const AFFECTED = 'Refund to the card: the credit note path goes.';

interface IntakeRow {
  id: string;
  number: number;
  status: string;
  kind: string;
  purpose: string;
  reason: string | null;
  verdict: string | null;
  submittedVersion: number | null;
  pinned: Record<string, string>;
}

type Entry = Proposal['changeRequests'][number];

const byText = (a: string, b: string): number => a.localeCompare(b);

async function workItemFor(id: string) {
  const workItem = await getWorkItemReader().get(customerId, id, EVERYONE);
  if (workItem === null) throw new Error('no work item');
  return workItem;
}

function entryOf(proposal: Proposal, key: string): Entry {
  const found = proposal.changeRequests.find((cr) => cr.key === key);
  if (found === undefined) throw new Error(`no ${key}`);
  return found;
}

describe('/api/cr-intake — reworking an Epic’s plan (stage 4, 9b)', () => {
  let h: TestHarness;

  const createWorkItem = async (body: Record<string, unknown> = {}) => {
    const res = await request(h.app)
      .post('/api/work-items')
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'Show the VAT number on invoices',
        description: "Every invoice shows the customer's VAT number.",
        acceptanceCriteria: 'The invoice shows the VAT number\nNo VAT number, none shown',
        projectIds: [projectId],
        ...body,
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as { id: string; displayNumber: string; updatedAt: string };
  };

  const createEpic = async (projectIds: string[]) =>
    await createWorkItem({
      kind: 'epic',
      title: 'Refunds',
      description: 'A customer can be refunded.',
      acceptanceCriteria:
        'An invoice can be refunded\nThe admin lists every refund\nNo refund twice',
      projectIds,
    });

  const start = (workItemId: string, body: Record<string, unknown> = {}) =>
    request(h.app)
      .post('/api/cr-intake/intakes')
      .send({ customerId, workItemId, ...body });

  const startWith = (workItemId: string, body: Record<string, unknown>) =>
    request(h.app)
      .post('/api/dev/cr-intake/intakes')
      .send({ customerId, workItemId, ...body });

  const detail = async (id: string) => {
    const res = await request(h.app).get(`/api/cr-intake/intakes/${id}?customerId=${customerId}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as {
      intake: IntakeRow;
      proposal: { version: number; submitted: boolean; proposal: Proposal } | null;
      decisions: { id: string }[];
      changeRequests: { key: string; changeRequestId: string; startedAt: string | null }[];
    };
  };

  const post = (id: string, action: string, body: Record<string, unknown> = {}) =>
    request(h.app)
      .post(`/api/cr-intake/intakes/${id}/${action}`)
      .send({ customerId, ...body });

  // A second project with its repository, checked out for intake too.
  const secondRepository = (): { projectId: string; repositoryId: string } => {
    const now = new Date();
    const otherProject = '00000000-0000-4000-8000-0000000000b1';
    const otherRepo = '00000000-0000-4000-8000-0000000000b2';
    h.store.projects.set(otherProject, {
      id: otherProject,
      productId: TEST_IDS.productId,
      name: 'Admin',
      description: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    h.store.repositories.set(otherRepo, {
      id: otherRepo,
      projectId: otherProject,
      name: 'admin',
      description: null,
      repoUrl: 'https://example.com/admin.git',
      defaultBranch: 'main',
      clonePath: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    h.intake.checkouts.addRepository(otherRepo, 'admin');
    return { projectId: otherProject, repositoryId: otherRepo };
  };

  const approve = async (id: string, version: number) => {
    const res = await post(id, 'approve', { version });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as { key: string; changeRequestId: string; started: boolean }[];
  };

  // A hosted intake: its session is where a spec submits the proposal a person's analyst would.
  const hosted = async (workItemId: string, body: Record<string, unknown> = {}) => {
    const res = await startWith(workItemId, {
      assignments: [{ activityType: 'cr_intake', agentId: HOSTED_AGENT }],
      ...body,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const intake = res.body.data as IntakeRow;
    return { id: intake.id, key: `cr-intake:${intake.id}`, intake };
  };

  // Submits through the session's own tool, so the gate the analyst meets is the one that runs.
  const submit = async (key: string, id: string, proposal: Proposal) => {
    const decisions = (await detail(id)).decisions;
    const result = await h.intake.sessions.call(key, 'submit_proposal', {
      ...proposal,
      decisions,
    });
    const view = await detail(id);
    expect(view.intake.status, JSON.stringify(result)).toBe('submitted');
    return view.intake.submittedVersion ?? 0;
  };

  // An Epic in two repositories, shaped and approved, then C1 started by a person (its workflow
  // moved it to design), C2 a draft after it. Then linked by hand: a draft and a started change
  // request.
  const epicWithPlan = async () => {
    const second = secondRepository();
    const epic = await createEpic([projectId, second.projectId]);
    const first = await start(epic.id);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    await h.intake.launcher.settled();
    const firstId = (first.body.data as IntakeRow).id;
    const [made1, made2] = await approve(firstId, 1);
    if (made1 === undefined || made2 === undefined) throw new Error('two change requests');
    // Plan step 1.8: approving the plan starts none; C1 is started as a person would.
    expect([made1.started, made2.started]).toEqual([false, false]);
    const c1 = made1.changeRequestId;
    const c2 = made2.changeRequestId;
    const startedC1 = await request(h.app).post(
      `/api/work-items/change-requests/${c1}/start?customerId=${customerId}`,
    );
    expect(startedC1.status, JSON.stringify(startedC1.body)).toBe(202);
    await setCrFixtureStatus(h.store, c1, 'design');

    const links = getWorkItemChangeRequests();
    const c3 = (await seedChangeRequest(h, { title: 'Credit notes for refunds' })).id;
    const c4 = (await seedChangeRequest(h, { title: 'Refund audit trail', status: 'design' })).id;
    for (const id of [c3, c4]) {
      await links.link(
        epic.id,
        {
          changeRequestId: id,
          repositoryId,
          covers: [{ id: 'DW3', text: 'No refund twice' }],
          after: [],
          source: MANUAL_SOURCE,
        },
        EVERYONE,
      );
    }
    const summaries = new Map(
      (await h.changeRequestGateway.summaries([c1, c2, c3, c4], EVERYONE)).map((s) => [s.id, s]),
    );
    const of = (id: string) => {
      const summary = summaries.get(id);
      if (summary === undefined) throw new Error(`no ${id}`);
      return { id, repositoryId: summary.repositoryId, title: summary.title };
    };
    return { epic, second, firstId, c1: of(c1), c2: of(c2), c3: of(c3), c4: of(c4) };
  };

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(async () => {
    await h.intake.launcher.settled();
    resetAllPorts();
    vi.restoreAllMocks();
  });

  describe('starting a rework', () => {
    it('refuses a work item that is not an Epic', async () => {
      const item = await createWorkItem();
      const res = await start(item.id, { purpose: 'rework', reason: REASON });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('REWORK_NEEDS_EPIC');
      expect(h.intake.store.intakes.size).toBe(0);
    });

    it('refuses a rework without its reason', async () => {
      const second = secondRepository();
      const epic = await createEpic([projectId, second.projectId]);
      for (const body of [{ purpose: 'rework' }, { purpose: 'rework', reason: '   ' }]) {
        const res = await start(epic.id, body);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
      }
      const dev = await startWith(epic.id, { purpose: 'rework' });
      expect(dev.status).toBe(400);
      // Past the schema, the service says so too.
      await expect(
        getIntakeService().start(customerId, epic.id, null, { purpose: 'rework' }),
      ).rejects.toMatchObject({ code: 'REWORK_NEEDS_REASON' });
      await expect(
        getIntakeService().start(customerId, epic.id, null, { purpose: 'rework', reason: ' ' }),
      ).rejects.toBeInstanceOf(IntakeRefusedError);
      expect(h.intake.store.intakes.size).toBe(0);
    });

    it('refuses an Epic that has no plan yet', async () => {
      const second = secondRepository();
      const epic = await createEpic([projectId, second.projectId]);
      const res = await start(epic.id, { purpose: 'rework', reason: REASON });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('REWORK_NEEDS_PLAN');
      expect(h.intake.store.intakes.size).toBe(0);
    });

    it('the Null agent’s rework keeps every change request that goes on; approved, the plan gains a version', async () => {
      const { epic, c1, c2, c3, c4 } = await epicWithPlan();
      await setCrFixtureStatus(h.store, c3.id, 'cancelled');
      const res = await start(epic.id, { purpose: 'rework', reason: REASON });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.data).toMatchObject({
        kind: 'epic',
        purpose: 'rework',
        reason: REASON,
        number: 2,
        mode: 'headless',
      });
      const id = (res.body.data as IntakeRow).id;
      await h.intake.launcher.settled();
      const view = await detail(id);
      expect(view.intake).toMatchObject({ status: 'submitted', verdict: 'proceed' });
      const proposal = view.proposal?.proposal;
      expect(proposal?.rework).toEqual({ drop: [], affected: [] });
      // The cancelled one is left out; every other is kept as it is.
      expect(
        proposal?.changeRequests
          .map((cr) => `${cr.existing?.changeRequestId ?? ''}:${cr.existing?.action ?? ''}`)
          .toSorted(byText),
      ).toEqual([c1.id, c2.id, c4.id].map((crId) => `${crId}:keep`).toSorted(byText));

      const made = await approve(id, view.intake.submittedVersion ?? 0);
      // Nothing created, nothing restated, nothing started.
      expect(made).toEqual([]);
      const plan = await getWorkItemChangeRequests().planOf(epic.id);
      expect(plan?.version).toBe(2);
      expect(plan?.source).toEqual({ feature: 'cr-intake', id });
      expect(plan?.plan.waves.flatMap((w) => w.changeRequests).toSorted(byText)).toEqual(
        [c1.id, c2.id, c4.id].toSorted(byText),
      );
      // _plans/high-level-design/plan.md, 5.3: the new version carries the rework's high-level
      // design, drawn over its three components.
      expect(plan?.plan['highLevel']).toEqual(proposal?.epicPlan?.highLevel);
      expect(proposal?.epicPlan?.highLevel).toMatchObject({
        profile: { shape: 'system', scale: 'medium' },
        views: [{ kind: 'change_map' }, { kind: 'flow' }],
      });
      expect((await getChangeRequestService().findById(c2.id))?.status).toBe('draft');
      expect(h.store.changeRequests.size).toBe(4);
    });
  });

  describe('a person’s rework', () => {
    type Epic = Awaited<ReturnType<typeof epicWithPlan>>;
    type Cr = Epic['c1'];

    // The next plan: C1 kept and told what changes; C2 a draft restated; C3 and C4 new, C3 listed
    // before the C4 it comes after; C5 (the one started by hand) kept and told nothing; the other
    // draft dropped.
    async function reworkProposal(ids: Epic, change: { restate: Cr; drop: Cr }) {
      const { epic, c1, c4 } = ids;
      const late = {
        id: 'new-late',
        repositoryId: ids.second.repositoryId,
        title: 'Refund notices',
      };
      const early = { id: 'new-early', repositoryId, title: 'Card refunds' };
      const proposal = nullReworkProposal(await workItemFor(epic.id), [
        c1,
        change.restate,
        late,
        early,
        c4,
      ]);
      const restated = entryOf(proposal, 'C2');
      restated.existing = { changeRequestId: change.restate.id, action: 'restate' };
      restated.title = 'List the refunds by card';
      for (const requirement of restated.requirements) {
        requirement.statement = ['The admin lists every refund by the card it went back to.'];
      }
      for (const key of ['C3', 'C4']) delete entryOf(proposal, key).existing;
      entryOf(proposal, 'C3').after = ['C4'];
      entryOf(proposal, 'C4').after = ['C2'];
      entryOf(proposal, 'C5').after = ['C3'];
      const plan = proposal.epicPlan;
      if (plan === undefined) throw new Error('no plan');
      plan.waves = [
        { changeRequests: ['C1'], why: 'It comes first.' },
        { changeRequests: ['C2'], why: 'It builds on C1.' },
        { changeRequests: ['C4'], why: 'It builds on C2.' },
        { changeRequests: ['C3'], why: 'It builds on C4.' },
        { changeRequests: ['C5'], why: 'It builds on C3.' },
      ];
      proposal.rework = {
        drop: [{ changeRequestId: change.drop.id, why: 'Card refunds need no credit note.' }],
        affected: [{ changeRequestId: c1.id, what: AFFECTED }],
      };
      return proposal;
    }

    it('is told why, each change request with where it is, and what landed since the plan', async () => {
      const ids = await epicWithPlan();
      h.baseMoves.addRepository(repositoryId, { at: new Date('2026-01-01T00:00:00.000Z') });
      h.baseMoves.land(
        repositoryId,
        ['refunds/card.ts'],
        new Date(Date.now() + 60_000),
        'Card refunds',
      );
      await h.baseMoves.refresh(repositoryId);

      const { key, intake } = await hosted(ids.epic.id, { purpose: 'rework', reason: REASON });
      expect(intake).toMatchObject({ purpose: 'rework', reason: REASON, kind: 'epic' });
      const open = h.intake.sessions.lastOpen(key);
      expect(open.params.systemPromptAppend).toContain(
        `## Reworking the plan of ${ids.epic.displayNumber}`,
      );
      const first = open.params.initialPrompt;
      expect(first).toContain(`## Why the plan is reworked\n\n${REASON}`);
      expect(first).toContain('## The Epic’s plan as it stands');
      expect(first).toContain(`— running (design), id ${ids.c1.id}`);
      expect(first).toContain(`— draft (draft), id ${ids.c2.id}`);
      expect(first).toContain(`— draft (draft), id ${ids.c3.id}`);
      expect(first).toContain(`— running (design), id ${ids.c4.id}`);
      expect(first).toContain('## What landed since the plan was written');
      expect(first).toContain('1 commit(s)');
      expect(first).toContain('"Card refunds"');
      expect(first).toContain('- admin: could not be read (no_checkout)');
    });

    it('approved: a plan version with affected, the draft restated and moved, the dropped one cancelled, the started ones untouched', async () => {
      const ids = await epicWithPlan();
      const { epic, c1, c4 } = ids;
      // The draft linked by hand is restated; the one the first intake made is dropped.
      const { c3: kept, c2: dropped } = ids;
      const keptBefore = await getChangeRequestService().findById(kept.id);
      const c1Before = await getChangeRequestService().findById(c1.id);
      const { id, key } = await hosted(epic.id, { purpose: 'rework', reason: REASON });
      const version = await submit(
        key,
        id,
        await reworkProposal(ids, { restate: kept, drop: dropped }),
      );

      const made = await approve(id, version);
      expect(made.map((m) => [m.key, m.started])).toEqual([
        ['C4', false],
        ['C3', false],
        ['C2', false],
      ]);
      expect(made.find((m) => m.key === 'C2')?.changeRequestId).toBe(kept.id);
      const early = made.find((m) => m.key === 'C4')?.changeRequestId ?? '';
      const late = made.find((m) => m.key === 'C3')?.changeRequestId ?? '';

      // 1. The plan, a new version with the ids and affected.
      const plan = await getWorkItemChangeRequests().planOf(epic.id);
      expect(plan?.version).toBe(2);
      expect(plan?.source).toEqual({ feature: 'cr-intake', id });
      expect(plan?.plan.waves.map((w) => w.changeRequests)).toEqual([
        [c1.id],
        [kept.id],
        [early],
        [late],
        [c4.id],
      ]);
      expect((plan?.plan as { affected?: unknown }).affected).toEqual([
        { changeRequestId: c1.id, what: AFFECTED },
      ]);

      // 2. The new ones, created in the order their after implies: the later one after the other.
      const links = new Map(
        (await getWorkItemChangeRequests().ofWorkItem(epic.id, EVERYONE)).map((l) => [
          l.changeRequestId,
          l,
        ]),
      );
      expect(links.get(early)?.after).toEqual([kept.id]);
      expect(links.get(late)?.after).toEqual([early]);
      expect(await getChangeRequestService().findById(late)).toMatchObject({
        status: 'draft',
        originKey: `cr-intake:${id}:C3`,
      });

      // 3. The restated draft: its brief rewritten, its origin kept, its link at the new version.
      const restated = await getChangeRequestService().findById(kept.id);
      const reworkPins = new Map(Object.entries((await detail(id)).intake.pinned));
      expect(restated).toMatchObject({
        title: 'List the refunds by card',
        status: 'draft',
        startedBy: null,
        originKey: keptBefore?.originKey,
        briefSha: reworkPins.get(kept.repositoryId),
      });
      expect(restated?.requirements).not.toBe(keptBefore?.requirements);
      expect(restated?.requirements).toContain('# List the refunds by card');
      expect(restated?.requirements).toContain(`From ${epic.displayNumber}`);
      // Its intake record is the rework's result.
      const record = [...h.store.activityRecords.values()].find(
        (r) => r.changeRequestId === kept.id && r.activityType === 'request_intake',
      );
      expect(JSON.stringify(record?.outputData)).toContain(
        'The admin lists every refund by the card it went back to.',
      );
      expect((restated?.metadata as { origin?: unknown }).origin).toEqual(
        (keptBefore?.metadata as { origin?: unknown }).origin,
      );
      expect(links.get(kept.id)?.after).toEqual([c1.id]);
      expect(links.get(kept.id)?.covers.map((line) => line.id)).toEqual(
        entryOf(await reworkProposal(ids, { restate: kept, drop: dropped }), 'C2').covers,
      );
      const inFlight = await getWorkItemsInFlight().links([c1.id, kept.id, c4.id], EVERYONE);
      expect(inFlight.get(kept.id)).toMatchObject({ planVersion: 2, planMoved: [] });
      expect((await detail(id)).changeRequests.map((c) => [c.key, c.changeRequestId])).toEqual(
        expect.arrayContaining([
          ['C2', kept.id],
          ['C3', late],
          ['C4', early],
        ]),
      );

      // 4. The dropped draft, cancelled.
      expect((await getChangeRequestService().findById(dropped.id))?.status).toBe('cancelled');

      // The started ones, untouched; only the one named is told the plan moved.
      expect(await getChangeRequestService().findById(c1.id)).toMatchObject({
        title: c1Before?.title,
        requirements: c1Before?.requirements,
        status: 'design',
      });
      expect((await getChangeRequestService().findById(c4.id))?.status).toBe('design');
      expect(inFlight.get(c1.id)).toMatchObject({
        planVersion: 1,
        planMoved: [{ version: 2, what: AFFECTED }],
      });
      expect(inFlight.get(c4.id)?.planMoved).toEqual([]);

      // The Dispatcher raises plan_moved for the one named, with the analyst's line.
      h.dispatch.invalidate(customerId);
      const report = await request(h.app).get('/api/dispatch').query({ customerId });
      expect(report.status, JSON.stringify(report.body)).toBe(200);
      const moved = (report.body.data.outOfDate as { kind: string }[]).filter(
        (f) => f.kind === 'plan_moved',
      );
      expect(moved).toEqual([
        expect.objectContaining({
          kind: 'plan_moved',
          changeRequest: expect.objectContaining({ id: c1.id }),
          version: 2,
          what: AFFECTED,
        }),
      ]);

      // 5. Nothing started: approving an Epic's plan starts none (plan step 1.8). (The one
      // workflow is C1's, started by a person after the first intake.)
      expect(h.store.startedWorkflows.size).toBe(1);
      expect((await detail(id)).intake.status).toBe('approved');
    });

    it('a retried approval writes no second plan version and finishes the drops', async () => {
      const ids = await epicWithPlan();
      const { epic } = ids;
      const { c3: kept, c2: dropped } = ids;
      const { id, key } = await hosted(epic.id, { purpose: 'rework', reason: REASON });
      const version = await submit(
        key,
        id,
        await reworkProposal(ids, { restate: kept, drop: dropped }),
      );
      const cancel = vi
        .spyOn(h.changeRequestGateway, 'cancelDraft')
        .mockRejectedValueOnce(new Error('the database is away'));

      const failed = await post(id, 'approve', { version });
      expect(failed.status).toBe(502);
      expect(failed.body.error.code).toBe('APPROVE_INCOMPLETE');
      expect((await detail(id)).intake.status).toBe('approving');
      expect((await getWorkItemChangeRequests().planOf(epic.id))?.version).toBe(2);
      expect((await getChangeRequestService().findById(dropped.id))?.status).toBe('draft');

      const again = await approve(id, version);
      expect(again.map((m) => m.key)).toEqual(['C4', 'C3', 'C2']);
      expect(cancel).toHaveBeenCalledTimes(2);
      expect(h.workItems.plans.get(epic.id)?.map((p) => p.version)).toEqual([1, 2]);
      expect((await getChangeRequestService().findById(dropped.id))?.status).toBe('cancelled');
      expect((await getChangeRequestService().findById(kept.id))?.title).toBe(
        'List the refunds by card',
      );
      // Each new one made once.
      const origins = [...h.store.changeRequests.values()]
        .map((cr) => cr.originKey)
        .filter((origin) => origin?.startsWith(`cr-intake:${id}:`));
      expect(origins.map((origin) => origin ?? '').toSorted(byText)).toEqual([
        `cr-intake:${id}:C3`,
        `cr-intake:${id}:C4`,
      ]);
      const inFlight = await getWorkItemsInFlight().links([kept.id], EVERYONE);
      expect(inFlight.get(kept.id)?.planVersion).toBe(2);
      expect((await detail(id)).intake.status).toBe('approved');
    });

    it('restates a draft an earlier intake of the Epic created', async () => {
      const ids = await epicWithPlan();
      const { epic, firstId } = ids;
      const { c2: restatedCr, c3: dropped } = ids;
      const { id, key } = await hosted(epic.id, { purpose: 'rework', reason: REASON });
      const version = await submit(
        key,
        id,
        await reworkProposal(ids, { restate: restatedCr, drop: dropped }),
      );

      const res = await post(id, 'approve', { version });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await getChangeRequestService().findById(restatedCr.id)).toMatchObject({
        title: 'List the refunds by card',
        originKey: `cr-intake:${firstId}:C2`,
      });
      expect((await getChangeRequestService().findById(dropped.id))?.status).toBe('cancelled');
      expect((await detail(id)).intake.status).toBe('approved');
      // The rework records it as its own: its brief is the rework's now.
      expect((await detail(id)).changeRequests).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'C2', changeRequestId: restatedCr.id }),
        ]),
      );
      expect((await detail(firstId)).changeRequests.map((c) => c.changeRequestId)).not.toContain(
        restatedCr.id,
      );
      const by = await request(h.app).get(`/api/cr-intake/by-change-request/${restatedCr.id}`);
      expect(by.status, JSON.stringify(by.body)).toBe(200);
      expect(by.body.data).toMatchObject({ id, purpose: 'rework' });
      const links = await getWorkItemsInFlight().links([restatedCr.id], EVERYONE);
      expect(links.get(restatedCr.id)?.planVersion).toBe(2);
    });

    // Plan step 1.8: approving a rework's plan starts nothing either; a restated draft whose turn
    // has come stays a draft for the Dispatcher or a person to start.
    it('starts nothing, not even a restated draft whose turn has come', async () => {
      const ids = await epicWithPlan();
      const { epic, c1 } = ids;
      const { c2: restatedCr, c3: dropped } = ids;
      const { id, key } = await hosted(epic.id, { purpose: 'rework', reason: REASON });
      const proposal = await reworkProposal(ids, { restate: restatedCr, drop: dropped });
      // It no longer comes after C1: beside it in the first wave.
      entryOf(proposal, 'C2').after = [];
      const plan = proposal.epicPlan;
      if (plan === undefined) throw new Error('no plan');
      plan.waves = [
        { changeRequests: ['C1', 'C2'], why: 'They come first.' },
        ...plan.waves.slice(2),
      ];
      const version = await submit(key, id, proposal);

      const made = await approve(id, version);
      expect(made.map((m) => [m.key, m.started])).toEqual([
        ['C4', false],
        ['C3', false],
        ['C2', false],
      ]);
      expect(await getChangeRequestService().findById(restatedCr.id)).toMatchObject({
        status: 'draft',
        startedBy: null,
      });
      const links = await getWorkItemChangeRequests().ofWorkItem(epic.id, EVERYONE);
      expect(links.find((l) => l.changeRequestId === restatedCr.id)?.after).toEqual([]);
      expect(
        (await detail(id)).changeRequests.find((c) => c.changeRequestId === restatedCr.id),
      ).toMatchObject({ key: 'C2', startedAt: null });
      // It waits under the plan it was restated in: nothing moved for it.
      expect(
        (await getWorkItemsInFlight().links([restatedCr.id], EVERYONE)).get(restatedCr.id),
      ).toMatchObject({ planVersion: 2, planMoved: [] });
      expect(h.store.startedWorkflows.size).toBe(1);
      expect((await getChangeRequestService().findById(c1.id))?.status).toBe('design');
    });

    // _plans/high-level-design/plan.md, 5.2: a rework's plan carries its high-level design as a
    // new Epic's does.
    it('a rework whose plan has no high-level design is refused at the gate', async () => {
      const ids = await epicWithPlan();
      const { key, id } = await hosted(ids.epic.id, { purpose: 'rework', reason: REASON });
      const proposal = await reworkProposal(ids, { restate: ids.c3, drop: ids.c2 });
      delete proposal.epicPlan?.highLevel;
      await expect(h.intake.sessions.call(key, 'submit_proposal', proposal)).rejects.toThrow(
        'Add epicPlan.highLevel',
      );
      expect((await detail(id)).intake.status).not.toBe('submitted');
    });

    it('a shaping intake that names an existing change request is refused at the gate', async () => {
      const ids = await epicWithPlan();
      const { key, id } = await hosted(ids.epic.id);
      const proposal = await reworkProposal(ids, { restate: ids.c3, drop: ids.c2 });
      await expect(h.intake.sessions.call(key, 'submit_proposal', proposal)).rejects.toThrow(
        "Only a rework of an Epic's plan carries rework or an existing change request.",
      );
      expect((await detail(id)).intake.status).not.toBe('submitted');
    });
  });

  describe('created in the order their after implies (a first intake too)', () => {
    it('a change request listed before the one it comes after still comes after it', async () => {
      const second = secondRepository();
      const epic = await createEpic([projectId, second.projectId]);
      const { id, key } = await hosted(epic.id);
      const proposal = nullProposal('epic_two_crs', await workItemFor(epic.id));
      entryOf(proposal, 'C1').after = ['C2'];
      entryOf(proposal, 'C2').after = [];
      const plan = proposal.epicPlan;
      if (plan === undefined) throw new Error('no plan');
      plan.waves = [
        { changeRequests: ['C2'], why: 'It comes first.' },
        { changeRequests: ['C1'], why: 'It builds on C2.' },
      ];
      const version = await submit(key, id, proposal);

      const made = await approve(id, version);
      // Plan step 1.8: approving an Epic's plan starts none, the first wave's C2 included.
      expect(made.map((m) => [m.key, m.started])).toEqual([
        ['C2', false],
        ['C1', false],
      ]);
      const c1 = made.find((m) => m.key === 'C1')?.changeRequestId;
      const c2 = made.find((m) => m.key === 'C2')?.changeRequestId;
      const links = await getWorkItemChangeRequests().ofWorkItem(epic.id, EVERYONE);
      expect(links.find((l) => l.changeRequestId === c1)?.after).toEqual([c2]);
      expect(links.find((l) => l.changeRequestId === c2)?.after).toEqual([]);
      // Listed in the proposal's order all the same.
      expect((await detail(id)).changeRequests.map((c) => c.key)).toEqual(['C1', 'C2']);
    });
  });
});
