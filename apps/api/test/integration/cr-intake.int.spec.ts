import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';

// Change request intake over HTTP (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e), against the fakes: an intake started headless on the Null agent
// and approved through the real gateway over the CR fakes; a hosted one played
// through the session's own tools — a draft, a batch asked and answered, an
// answer while parked, a skip, a changed answer, a comment after submit; and
// every refusal the plan names.

import { randomUUID } from 'node:crypto';
import type { Proposal } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { nullProposal } from '../../src/change-requests/core/cr-intake/null-proposals.js';
import { getChangeRequestGateway } from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getFeatureHeadlessRuns } from '../../src/change-requests/core/ports/FeatureHeadlessRuns.port.js';
import { getIntakeActions } from '../../src/change-requests/core/ports/IntakeActions.port.js';
import {
  DISPATCH_DECISION,
  DISPATCH_STOP_AFTER,
} from '../../src/platform/core/domain/settings/dispatcher.js';
import {
  SESSION_MAX_TOOL_CALLS,
  SESSION_MAX_TURNS,
} from '../../src/platform/core/domain/settings/sessions.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { CrNotStartableError } from '../../src/shared/core/domain/errors.js';
import { getAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { getWorkItemReader } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { HEADLESS_BASE_PROMPT, HOSTED_BASE_PROMPT } from '../_helpers/cr-intake-harness.js';
import { CODE_MAP } from '../_helpers/dispatch.js';
import { closeEditors, editorOf } from '../_helpers/editor-session.js';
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
const HUMAN_AGENT = '00000000-0000-4000-8000-000000000031';

interface IntakeRow {
  id: string;
  number: number;
  status: string;
  mode: string;
  kind: string;
  verdict: string | null;
  submittedVersion: number | null;
  sessionKey: string | null;
  pinned: Record<string, string>;
}

// The proposal the Null agent would submit for the work item: one that
// passes the gate.
async function proposalFor(workItemId: string): Promise<Proposal> {
  const workItem = await getWorkItemReader().get(customerId, workItemId, EVERYONE);
  if (workItem === null) throw new Error('no work item');
  return nullProposal('one_cr', workItem);
}

const byText = (a: string, b: string): number => a.localeCompare(b);

// A question with its case, as the judge asks it.
function question(text: string) {
  return {
    question: text,
    why: 'It decides what the invoice shows.',
    affects: ['C1.R1'],
    options: [
      {
        id: 'a',
        label: 'Under the address',
        detail: 'Beside the name',
        recommended: true,
        reason: 'Where the tax office looks',
      },
      { id: 'b', label: 'In the footer', detail: 'Small print' },
    ],
  };
}

describe('/api/cr-intake', () => {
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

  const start = (workItemId: string) =>
    request(h.app).post('/api/cr-intake/intakes').send({ customerId, workItemId });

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
      questions: { id: string; answer: unknown; history: unknown[] }[];
      decisions: { id: string; source: string; questionId: string | null }[];
      comments: { anchor: string; text: string }[];
      changeRequests: { key: string; changeRequestId: string; startedAt: string | null }[];
    };
  };

  const post = (id: string, action: string, body: Record<string, unknown> = {}) =>
    request(h.app)
      .post(`/api/cr-intake/intakes/${id}/${action}`)
      .send({ customerId, ...body });

  // A headless intake on the Null agent, run to `submitted`.
  const submittedHeadless = async (
    workItemId: string,
    stepParameters?: Record<string, unknown>,
  ) => {
    const res =
      stepParameters === undefined
        ? await start(workItemId)
        : await startWith(workItemId, { stepParameters });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await h.intake.launcher.settled();
    return (res.body.data as IntakeRow).id;
  };

  const hosted = async (workItemId: string) => {
    const res = await startWith(workItemId, {
      assignments: [
        { activityType: 'cr_intake', agentId: HOSTED_AGENT },
        { activityType: 'design_triage', agentId: TEST_IDS.nullAgentId },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const intake = res.body.data as IntakeRow;
    return { id: intake.id, key: `cr-intake:${intake.id}` };
  };

  // A second project with its repository, checked out for intake too.
  const secondRepository = (): { projectId: string; repositoryId: string } => {
    const now = new Date();
    const otherProject = randomUUID();
    const otherRepo = randomUUID();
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

  const createEpic = async (projectIds: string[]) =>
    await createWorkItem({
      kind: 'epic',
      title: 'Refunds',
      description: 'A customer can be refunded.',
      acceptanceCriteria:
        'An invoice can be refunded\nThe admin lists every refund\nNo refund twice',
      projectIds,
    });

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(async () => {
    // A headless run a spec did not wait for ends before its ports go.
    await h.intake.launcher.settled();
    resetAllPorts();
    vi.restoreAllMocks();
  });

  describe('headless, on the Null agent', () => {
    it('reads the work item and submits one change request', async () => {
      const item = await createWorkItem();
      const res = await start(item.id);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.data).toMatchObject({ mode: 'headless', kind: 'request', number: 1 });
      expect(h.intake.launcher.launched).toEqual([
        { intakeId: res.body.data.id as string, agentId: TEST_IDS.nullAgentId },
      ]);
      await h.intake.launcher.settled();
      expect(h.intake.launcher.results).toEqual([{ status: 'submitted' }]);

      const view = await detail(res.body.data.id as string);
      expect(view.intake).toMatchObject({
        status: 'submitted',
        verdict: 'proceed',
        submittedVersion: 1,
      });
      expect(new Map(Object.entries(view.intake.pinned)).get(repositoryId)).toMatch(
        /^[0-9a-f]{40}$/,
      );
      expect(view.proposal).toMatchObject({ version: 1, submitted: true });
      expect(view.proposal?.proposal.changeRequests).toHaveLength(1);
      expect(view.proposal?.proposal.needs).toEqual(
        view.proposal?.proposal.changeRequests[0]?.requirements,
      );
      expect(view.proposal?.proposal.needs).toMatchObject([
        { id: 'R1', derivedFrom: 'DW1' },
        { id: 'R2', derivedFrom: 'DW2' },
      ]);
      expect(view.proposal?.proposal.changeRequests[0]).toMatchObject({
        key: 'C1',
        repositoryId,
        covers: ['DW1', 'DW2'],
      });
      // The run's checkouts go when it ends.
      expect(h.intake.checkouts.released).toContain(res.body.data.id);
    });

    // failures-always-visible 1.3 — a run that throws ends the intake
    // `failed`, with why, instead of leaving it open with nothing running it.
    it('a run that throws ends the intake failed and keeps why', async () => {
      vi.spyOn(getFeatureHeadlessRuns(), 'open').mockRejectedValue(
        new Error('provider route unreachable'),
      );
      const item = await createWorkItem();
      const res = await start(item.id);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      await h.intake.launcher.settled();
      expect(h.intake.launcher.results).toEqual([
        { status: 'failed', message: 'provider route unreachable' },
      ]);
      await expect(h.intake.store.get(res.body.data.id as string)).resolves.toMatchObject({
        status: 'failed',
        failureReason: 'provider route unreachable',
      });
      // …and the page reads it back (failures-always-visible 2.5).
      const view = await detail(res.body.data.id as string);
      expect(view.intake).toMatchObject({
        status: 'failed',
        failureReason: 'provider route unreachable',
      });
      expect(h.intake.checkouts.released).toContain(res.body.data.id);
    });

    it('approve creates the change request with its intake result, links it and starts it', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);

      const res = await post(id, 'approve', { version: 1 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toEqual([
        { key: 'C1', changeRequestId: expect.any(String), started: true },
      ]);
      const crId = res.body.data[0].changeRequestId as string;

      const cr = await getChangeRequestService().findById(crId);
      expect(cr).toMatchObject({
        repositoryId,
        title: 'Show the VAT number on invoices',
        originKey: `cr-intake:${id}:C1`,
      });
      expect(cr?.requirements).toContain(item.displayNumber);
      // Started: its branch was cut and its workflow started.
      expect(cr?.featureBranchName).not.toBeNull();

      const view = await detail(id);
      expect(view.intake.status).toBe('approved');
      expect(view.changeRequests).toMatchObject([
        { key: 'C1', changeRequestId: crId, startedAt: expect.any(String) },
      ]);

      const links = await request(h.app).get(
        `/api/work-items/${item.id}/change-requests?customerId=${customerId}`,
      );
      expect(links.status).toBe(200);
      expect(links.body.data.changeRequests).toMatchObject([
        {
          changeRequestId: crId,
          covers: [
            { id: 'DW1', text: 'The invoice shows the VAT number' },
            { id: 'DW2', text: 'No VAT number, none shown' },
          ],
          source: { feature: 'cr-intake', id },
        },
      ]);

      const workItem = await request(h.app).get(
        `/api/work-items/${item.id}?customerId=${customerId}`,
      );
      expect(workItem.body.data).toMatchObject({ status: 'in_progress' });

      const by = await request(h.app).get(`/api/cr-intake/by-change-request/${crId}`);
      expect(by.body.data).toMatchObject({ id, status: 'approved' });

      const again = await post(id, 'approve', { version: 1 });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('ALREADY_APPROVED');
    });

    it('approve gives each change request its repository’s pin as the commit its brief was written against', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);
      const pinned = new Map(Object.entries((await detail(id)).intake.pinned)).get(repositoryId);
      expect(pinned).toMatch(/^[0-9a-f]{40}$/);

      const res = await request(h.app)
        .post(`/api/dev/cr-intake/intakes/${id}/approve`)
        .send({ customerId, version: 1, start: false });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const cr = await getChangeRequestService().findById(
        res.body.data[0].changeRequestId as string,
      );
      expect(cr).toMatchObject({ status: 'draft', briefSha: pinned, baseSha: null });
    });

    it('approve gives a change request in a repository the intake did not pin no brief commit', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);
      // As an intake that pinned only its work item's other repositories.
      const intake = h.intake.store.intakes.get(id);
      if (intake === undefined) throw new Error('no intake');
      intake.pinned = {};

      const res = await request(h.app)
        .post(`/api/dev/cr-intake/intakes/${id}/approve`)
        .send({ customerId, version: 1, start: false });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const cr = await getChangeRequestService().findById(
        res.body.data[0].changeRequestId as string,
      );
      expect(cr?.briefSha).toBeNull();
    });

    it('the harness approves with autoMerge off and starts the change request itself', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);
      const res = await request(h.app)
        .post(`/api/dev/cr-intake/intakes/${id}/approve`)
        .send({ customerId, version: 1, autoMerge: false, start: false });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject([{ key: 'C1', started: false }]);
      const cr = await getChangeRequestService().findById(
        res.body.data[0].changeRequestId as string,
      );
      expect(cr).toMatchObject({ autoMerge: false, status: 'draft', featureBranchName: null });
      const started = await request(h.app).post(`/api/change-requests/${cr?.id ?? ''}/start`);
      expect(started.status, JSON.stringify(started.body)).toBe(202);
    });

    it('approve names the version read: an older or unknown one is refused STALE', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);
      const res = await post(id, 'approve', { version: 2 });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('STALE');
      expect((await detail(id)).intake.status).toBe('submitted');
    });

    it('two approves at once: one runs, the other is refused', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);
      const [a, b] = await Promise.all([
        post(id, 'approve', { version: 1 }),
        post(id, 'approve', { version: 1 }),
      ]);
      const statuses = [a.status, b.status].toSorted((x, y) => x - y);
      expect(statuses).toEqual([200, 409]);
      const refused = a.status === 409 ? a : b;
      expect(['APPROVING', 'ALREADY_APPROVED']).toContain(refused.body.error.code);
      expect((await detail(id)).changeRequests).toHaveLength(1);
    });

    it('a failure part-way leaves it approving; approving again continues and creates nothing twice', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);
      const gateway = getChangeRequestGateway();
      const startSpy = vi
        .spyOn(gateway, 'start')
        .mockRejectedValueOnce(new Error('the workflow engine is away'));

      const failed = await post(id, 'approve', { version: 1 });
      expect(failed.status).toBe(502);
      expect(failed.body.error.code).toBe('APPROVE_INCOMPLETE');
      expect(failed.body.error.details.created).toEqual([
        { key: 'C1', changeRequestId: expect.any(String) },
      ]);
      expect((await detail(id)).intake.status).toBe('approving');

      const continued = await post(id, 'approve', { version: 1 });
      expect(continued.status, JSON.stringify(continued.body)).toBe(200);
      expect(continued.body.data[0].changeRequestId).toBe(
        failed.body.error.details.created[0].changeRequestId,
      );
      expect(startSpy).toHaveBeenCalledTimes(2);
      const crs = [...h.store.changeRequests.values()].filter(
        (cr) => cr.originKey === `cr-intake:${id}:C1`,
      );
      expect(crs).toHaveLength(1);
    });

    it('a failure between the link and its record continues without linking twice', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);
      vi.spyOn(h.intake.store, 'recordChangeRequest').mockRejectedValueOnce(
        new Error('the database is away'),
      );
      const failed = await post(id, 'approve', { version: 1 });
      expect(failed.status).toBe(502);
      const continued = await post(id, 'approve', { version: 1 });
      expect(continued.status, JSON.stringify(continued.body)).toBe(200);
      const links = await getWorkItemChangeRequests().ofWorkItem(item.id, EVERYONE);
      expect(links).toHaveLength(1);
      expect((await detail(id)).changeRequests).toMatchObject([
        { key: 'C1', startedAt: expect.any(String) },
      ]);
    });

    // A local intake stuck in `approving`: its change request started, but the start was never
    // recorded, and the change request then ran to its end. Approving again must not refuse forever.
    it('a start not recorded, its change request since completed: approving again finishes', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);
      const record = h.intake.store.recordChangeRequest.bind(h.intake.store);
      vi.spyOn(h.intake.store, 'recordChangeRequest').mockImplementation((intakeId, row) =>
        row.startedAt === undefined
          ? record(intakeId, row)
          : Promise.reject(new Error('the database is away')),
      );
      const failed = await post(id, 'approve', { version: 1 });
      expect(failed.status).toBe(502);
      expect((await detail(id)).intake.status).toBe('approving');
      vi.restoreAllMocks();
      const crId = failed.body.error.details.created[0].changeRequestId as string;
      const cr = h.store.changeRequests.get(crId);
      if (cr === undefined) throw new Error('the change request was not made');
      h.store.changeRequests.set(crId, { ...cr, status: 'completed' });
      // What the start says of a change request that ran to its end (as on local).
      vi.spyOn(getChangeRequestGateway(), 'start').mockRejectedValueOnce(
        new CrNotStartableError(crId, 'completed'),
      );

      const continued = await post(id, 'approve', { version: 1 });
      expect(continued.status, JSON.stringify(continued.body)).toBe(200);
      expect((await detail(id)).changeRequests).toMatchObject([
        { key: 'C1', changeRequestId: crId, startedAt: expect.any(String) },
      ]);
      expect((await detail(id)).intake.status).not.toBe('approving');
    });

    it('approve after the work item changed is refused, and the analyst is told', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);
      const edit = await request(h.app)
        .patch(`/api/work-items/${item.id}`)
        .send({
          clientId,
          customerId,
          kind: 'request',
          title: 'Show the VAT number on invoices',
          description: "Every invoice shows the customer's VAT number.",
          acceptanceCriteria: 'The invoice shows the VAT number\nIt shows on credit notes too',
          projectIds: [projectId],
          updatedAt: item.updatedAt,
        });
      expect(edit.status, JSON.stringify(edit.body)).toBe(200);

      const res = await post(id, 'approve', { version: 1 });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('WORK_ITEM_CHANGED');
      expect((await detail(id)).intake.status).toBe('drafting');
      expect(h.store.changeRequests.size).toBe(0);

      await h.intake.launcher.settled();
      const revised = await detail(id);
      expect(revised.intake.status).toBe('submitted');
      const again = await post(id, 'approve', { version: revised.intake.submittedVersion });
      expect(again.status, JSON.stringify(again.body)).toBe(200);
    });

    it('a work item changed under a submitted intake sends it back to the analyst at once, and approve then passes', async () => {
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id);
      const launches = h.intake.launcher.launched.length;

      await h.intake.service.workItemChanged(customerId, item.id);
      expect(h.intake.launcher.launched.length).toBe(launches);
      expect((await detail(id)).intake.status).toBe('submitted');

      const edit = await request(h.app)
        .patch(`/api/work-items/${item.id}`)
        .send({
          clientId,
          customerId,
          kind: 'request',
          title: 'Show the VAT number on invoices',
          description: "Every invoice shows the customer's VAT number.",
          acceptanceCriteria: 'The invoice shows the VAT number\nIt shows on credit notes too',
          projectIds: [projectId],
          updatedAt: item.updatedAt,
        });
      expect(edit.status, JSON.stringify(edit.body)).toBe(200);

      await h.intake.service.workItemChanged(customerId, item.id);
      expect(h.intake.launcher.launched.length).toBe(launches + 1);
      expect(h.intake.launcher.launched.at(-1)?.followUp).toContain('changed since you read it');
      await h.intake.launcher.settled();

      const revised = await detail(id);
      expect(revised.intake.status).toBe('submitted');
      expect(revised.intake.submittedVersion).toBeGreaterThan(1);
      const res = await post(id, 'approve', { version: revised.intake.submittedVersion });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    });
  });

  describe('a work item with a proposed approach (_plans/plans-in-rogo-work-units.md, 1.7)', () => {
    it('approve after only its proposed approach changed is refused WORK_ITEM_CHANGED', async () => {
      const item = await createWorkItem({ guidance: '1. Read the VAT number\n2. Print it' });
      const id = await submittedHeadless(item.id);
      const edit = await request(h.app)
        .patch(`/api/work-items/${item.id}`)
        .send({
          clientId,
          customerId,
          kind: 'request',
          title: 'Show the VAT number on invoices',
          description: "Every invoice shows the customer's VAT number.",
          acceptanceCriteria: 'The invoice shows the VAT number\nNo VAT number, none shown',
          guidance: '1. Read the VAT number\n2. Print it under the address',
          projectIds: [projectId],
          updatedAt: item.updatedAt,
        });
      expect(edit.status, JSON.stringify(edit.body)).toBe(200);
      expect(edit.body.data.guidance).toBe('1. Read the VAT number\n2. Print it under the address');

      const res = await post(id, 'approve', { version: 1 });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('WORK_ITEM_CHANGED');
      expect(h.store.changeRequests.size).toBe(0);
    });
  });

  describe('starting', () => {
    it('refuses an Initiative, a closed work item and a second open intake', async () => {
      const initiative = await createWorkItem({
        kind: 'initiative',
        description: 'Payments grow up',
        acceptanceCriteria: undefined,
        projectIds: [],
      });
      const refused = await start(initiative.id);
      expect(refused.status).toBe(422);
      expect(refused.body.error.code).toBe('NOT_A_SOURCE');

      const item = await createWorkItem();
      const first = await start(item.id);
      expect(first.status).toBe(201);
      const second = await start(item.id);
      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe('INTAKE_OPEN');
      expect(second.body.error.details.intake).toMatchObject({ id: first.body.data.id });

      const done = await createWorkItem();
      const status = await request(h.app)
        .patch(`/api/work-items/${done.id}/status`)
        .send({ customerId, status: 'done', updatedAt: done.updatedAt });
      expect(status.status, JSON.stringify(status.body)).toBe(200);
      const closed = await start(done.id);
      expect(closed.status).toBe(409);
      expect(closed.body.error.code).toBe('WORK_ITEM_CLOSED');
    });

    it('refuses a Request that already has a live change request, not one whose CR failed', async () => {
      const item = await createWorkItem();
      const cr = await seedChangeRequest(h, { title: 'Already doing it', status: 'design' });
      const link = await request(h.app)
        .post(`/api/work-items/${item.id}/change-requests/link`)
        .send({ customerId, changeRequestId: cr.id, covers: ['DW1'], updatedAt: item.updatedAt });
      expect(link.status, JSON.stringify(link.body)).toBe(200);

      const refused = await start(item.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('HAS_CHANGE_REQUEST');

      await setCrFixtureStatus(h.store, cr.id, 'failed');
      const started = await start(item.id);
      expect(started.status, JSON.stringify(started.body)).toBe(201);
    });

    it('refuses an agent that runs no model', async () => {
      const item = await createWorkItem();
      const res = await startWith(item.id, {
        assignments: [{ activityType: 'cr_intake', agentId: HUMAN_AGENT }],
      });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('NO_AGENT');
    });

    it("finds nothing of another customer's", async () => {
      const item = await createWorkItem();
      const res = await request(h.app)
        .post('/api/cr-intake/intakes')
        .send({ customerId: randomUUID(), workItemId: item.id });
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('WORK_ITEM_NOT_FOUND');
    });
  });

  describe("the customer's open intakes", () => {
    it('lists every open one in one read, and none cancelled or of another customer', async () => {
      const waiting = await createWorkItem();
      const waitingId = await submittedHeadless(waiting.id);
      const dropped = await createWorkItem({ title: 'Show the VAT number on receipts' });
      const droppedId = await submittedHeadless(dropped.id);
      expect((await post(droppedId, 'cancel')).status).toBe(204);

      const res = await request(h.app).get(`/api/cr-intake/intakes/open?customerId=${customerId}`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toEqual([
        {
          id: waitingId,
          workItemId: waiting.id,
          number: 1,
          status: 'submitted',
          verdict: 'proceed',
        },
      ]);

      const other = await request(h.app).get(
        `/api/cr-intake/intakes/open?customerId=${randomUUID()}`,
      );
      expect(other.status).toBe(200);
      expect(other.body.data).toEqual([]);
      expect((await request(h.app).get('/api/cr-intake/intakes/open')).status).toBe(400);
    });
  });

  describe('hosted, the person in the conversation', () => {
    it('opens a session with the prompt, the tools and the checkouts', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      const open = h.intake.sessions.lastOpen(key);
      expect(open).toMatchObject({
        key,
        owner: { kind: 'feature', feature: 'cr-intake', id, customerId },
        harness: 'claude_code',
        agentId: HOSTED_AGENT,
      });
      expect(open.params.systemPromptAppend).toContain(HOSTED_BASE_PROMPT);
      expect(open.params.systemPromptAppend).not.toContain(HEADLESS_BASE_PROMPT);
      expect(open.params.initialPrompt).toContain(item.displayNumber);
      expect(open.params.initialPrompt).toContain('**DW1** The invoice shows the VAT number');
      expect(open.params.sessionTools?.tools.map((t) => t.name).toSorted()).toEqual([
        'ask_owner',
        'check_citation',
        'check_environment',
        'check_results',
        'check_status',
        // Its dry run, a run tool (model-step-tools 3.1).
        'check_submission',
        // The code map (model-step-tools 5.4).
        'code_map',
        'file_at',
        'history',
        'list_files',
        'locate_symbol',
        // What it owes (model-step-tools 5.3).
        'obligations',
        'quote_at',
        // Its checkouts' files (model-step-tools 4.1).
        'read_file',
        'record_decision',
        // The owner's shape from their words (_plans/intake-reruns-and-ask-about-intake.md, 3.5).
        'record_owner_shape',
        'references',
        'reset_experiment',
        'run_check',
        'search_files',
        'spec_files',
        'submit_proposal',
        'update_proposal',
        'write_experiment',
      ]);
      expect(open.params.cwd).toContain(id);
      // `sessions.maxTurns`' default, never the agent row's 100 (agent-run-caps-as-settings 2.4).
      expect(open.params.maxTurns).toBe(1000);
      expect((await detail(id)).intake).toMatchObject({ mode: 'auto_session', sessionKey: key });
    });

    it('requires another submit for a legacy version missing its needs', async () => {
      const item = await createWorkItem();
      const { id } = await hosted(item.id);
      const work = await getWorkItemReader().get(customerId, item.id, EVERYONE);
      if (!work) throw new Error('Missing work item');
      await h.intake.store.addProposal(id, {
        proposal: nullProposal('one_cr', work),
        changed: [],
        submitted: true,
        verdict: 'proceed',
      });
      const approval = await post(id, 'approve', { version: 1 });
      expect(approval.status).toBe(409);
      expect(JSON.stringify(approval.body)).toContain('NOT_SUBMITTED');
      const view = await detail(id);
      expect(view.changeRequests).toHaveLength(0);
      expect(view.intake.status).toBe('drafting');
    });

    it('approves a large proposal on its first submit without another model call', async () => {
      const lines = Array.from(
        { length: 27 },
        (_, index) => `Funnel ${String(index + 1)} opens independently in the Simulator.`,
      );
      const item = await createWorkItem({
        title: 'Open each funnel separately',
        description: 'Every funnel can be opened in the Simulator on its own screen.',
        acceptanceCriteria: lines.join('\n'),
      });
      const { id, key } = await hosted(item.id);
      const work = await getWorkItemReader().get(customerId, item.id, EVERYONE);
      if (!work) throw new Error('Missing work item');
      const proposal = nullProposal('one_cr', work);
      const [cr] = proposal.changeRequests;
      if (!cr) throw new Error('Missing change request');
      expect(cr.requirements).toHaveLength(27);
      cr.scope.in = lines;
      for (const requirement of cr.requirements) {
        requirement.statement =
          requirement.id === 'R1'
            ? ['Every funnel can be opened in the Simulator on its own screen.']
            : Array.from(
                { length: 12 },
                (_, index) =>
                  `At step ${String(index + 1)} the owner must see the current funnel and must be able to return to its own screen; the Simulator retains the selections when the owner switches to another funnel and returns.`,
              );
        requirement.acceptanceCriteria = Array.from({ length: 8 }, (_, index) => ({
          id: `${requirement.id}-AC${String(index + 1)}`,
          shape: 'example',
          criterion: `On screen ${String(index + 1)} the selected funnel is visible.`,
        }));
      }
      const run = vi.spyOn(getFeatureHeadlessRuns(), 'open');
      await h.intake.sessions.call(key, 'submit_proposal', { ...proposal });
      expect(run).not.toHaveBeenCalled();
      expect(h.model.requests).toHaveLength(0);
      expect(h.textCompletion.calls).toHaveLength(0);
      const view = await detail(id);
      expect(view).toMatchObject({ refusedSubmits: 0, proposal: { version: 1, submitted: true } });
      expect(view.proposal?.proposal.needs).toEqual(cr.requirements);
      const approval = await post(id, 'approve', { version: 1 });
      expect(approval.status, JSON.stringify(approval.body)).toBe(200);
      expect(approval.body.data).toEqual([
        { key: 'C1', changeRequestId: expect.any(String), started: true },
      ]);
    });

    it('stores one accepted version with the analyst’s ids and links after a refusal', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      const work = await getWorkItemReader().get(customerId, item.id, EVERYONE);
      if (!work) throw new Error('Missing work item');
      const proposal = nullProposal('one_cr', work);
      const first = proposal.changeRequests[0]?.requirements[0];
      if (!first) throw new Error('Missing requirement');
      first.rationale = 'Implementation notes';
      first.derivedFrom = 'DW1 from code';
      await expect(
        h.intake.sessions.call(key, 'submit_proposal', { ...proposal, changeRequests: [] }),
      ).rejects.toThrow();
      expect(await detail(id)).toMatchObject({ refusedSubmits: 1 });
      await h.intake.sessions.call(key, 'submit_proposal', { ...proposal });
      const view = await detail(id);
      expect(view).toMatchObject({
        refusedSubmits: 0,
        proposal: {
          version: 1,
          submitted: true,
          proposal: {
            needs: [
              { id: 'R1', derivedFrom: 'DW1', acceptanceCriteria: [{ id: 'R1-AC1' }] },
              { id: 'R2', derivedFrom: 'DW2' },
            ],
          },
        },
      });
      expect(view.proposal?.proposal.needs?.[0]).not.toHaveProperty('rationale');
    });

    it('caps the session at sessions.maxTurns set for the repository its agent was chosen for', async () => {
      await h.settings.override(SESSION_MAX_TURNS, 9, { level: 'customer', id: customerId });
      await h.settings.override(SESSION_MAX_TURNS, 11, { level: 'repository', id: repositoryId });
      const item = await createWorkItem();
      const { key } = await hosted(item.id);
      expect(h.intake.sessions.lastOpen(key).params.maxTurns).toBe(11);
    });

    it('caps a dsh session at sessions.maxToolCalls', async () => {
      const hostedAgent = h.store.agents.get(HOSTED_AGENT);
      if (hostedAgent === undefined) throw new Error('no hosted agent');
      h.store.agents.set(HOSTED_AGENT, {
        ...hostedAgent,
        harness: 'dsh',
        model: 'qwen3-coder',
        family: 'qwen',
        authMode: 'none',
      });
      await h.settings.override(SESSION_MAX_TURNS, 11, { level: 'repository', id: repositoryId });
      await h.settings.override(SESSION_MAX_TOOL_CALLS, 27, {
        level: 'repository',
        id: repositoryId,
      });
      const item = await createWorkItem();
      const { key } = await hosted(item.id);
      const open = h.intake.sessions.lastOpen(key);
      expect(open.harness).toBe('dsh');
      expect(open.params.maxTurns).toBe(27);
    });

    it('a draft, a batch asked and answered, decisions, a submit, then approve', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      const proposal = await proposalFor(item.id);

      await h.intake.sessions.call(key, 'update_proposal', {
        verdict: { outcome: 'proceed' },
        understood: proposal.understood,
      });
      expect((await detail(id)).intake.status).toBe('drafting');

      const asked = h.intake.sessions.call(key, 'ask_owner', {
        questions: [question('Where does the VAT number go?')],
      });
      await vi.waitFor(async () => {
        expect((await detail(id)).intake.status).toBe('asking');
      });
      const editor = await editorOf(h, 'operator', { customerId });
      await editor.ok('intake_question_level', {
        intakeId: id,
        questionId: 'Q1',
        level: 'technical',
      });
      expect((await detail(id)).questions).toMatchObject([{ id: 'Q1', level: 'technical' }]);
      await closeEditors();
      const answered = await post(id, 'answers', {
        answers: [{ questionId: 'Q1', useRecommendation: true }],
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(204);
      expect(await asked).toMatchObject({ answers: [{ questionId: 'Q1' }] });
      expect(h.intake.sessions.answered).toEqual([
        { key, callId: expect.any(String), answers: [{ questionId: 'Q1', optionId: 'a' }] },
      ]);

      await h.intake.sessions.call(key, 'record_decision', {
        decisions: [
          {
            id: 'D1',
            decision: 'Where the VAT number goes',
            chosen: 'Under the address',
            reason: 'The owner chose it',
            source: 'owner',
            questionId: 'Q1',
          },
        ],
      });
      const submitted = { ...proposal, decisions: [...(await detail(id)).decisions] };
      await h.intake.sessions.call(key, 'submit_proposal', submitted);
      const view = await detail(id);
      expect(view.intake).toMatchObject({ status: 'submitted', verdict: 'proceed' });
      expect(view.questions).toMatchObject([{ id: 'Q1', answer: { useRecommendation: true } }]);

      const res = await post(id, 'approve', { version: view.intake.submittedVersion });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const crId = res.body.data[0].changeRequestId as string;
      // The harness's pins, other than intake's own, at the CR's scope.
      const pinned = [...h.store.activityAgents.values()].filter(
        (a) => a.scopeLevel === 'change_request' && a.scopeId === crId,
      );
      expect(pinned.map((a) => a.activityType)).toEqual(['design_triage']);
      expect(h.intake.sessions.closed).toContain(key);
      // The Dashboard was told of every move, the analyst's own tools' too
      // (stage 3, 6b): started, drafting, the batch asked and asking,
      // drafting again, submitted, approving, approved.
      const told = h.workSignal.of('intake', id);
      expect(told.length).toBeGreaterThanOrEqual(8);
      expect(new Set(told.map((s) => s.customerId))).toEqual(new Set([customerId]));
    });

    // A single change request starts at approval through the start admission
    // (_plans/functional-areas/functional-area-hierarchy.md, 5.3): one whose functional area
    // meets running work waits — created and linked, not started, nothing claimed.
    // With no stop point and the `hold` policy, the start itself is held; with a stop point (the
    // default) it starts into design and waits at its release instead.
    it('approve of one change request that meets running work creates it and leaves it waiting', async () => {
      await h.settings.override(DISPATCH_STOP_AFTER, 'none');
      await h.settings.override(DISPATCH_DECISION, 'hold');
      h.store.branchFiles.set(`${repositoryId}:develop`, new Map(CODE_MAP));
      // Implementing: one still designing holds nothing (`placeOf`).
      const running = await seedChangeRequest(h, {
        title: 'Payments rework',
        status: 'implementation',
      });
      const row = h.store.changeRequests.get(running.id);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(running.id, {
        ...row,
        metadata: { ...row.metadata, areas: [{ area: 'payments', role: 'primary' }] },
      });

      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      const proposal = await proposalFor(item.id);
      await h.intake.sessions.call(key, 'submit_proposal', {
        ...proposal,
        changeRequests: proposal.changeRequests.map((cr) => ({
          ...cr,
          areas: [
            {
              area: 'refunds',
              role: 'primary',
              status: 'existing',
              reason: 'Refunds show the VAT number.',
            },
          ],
        })),
      });
      const view = await detail(id);
      expect(view.intake.status, JSON.stringify(view.intake)).toBe('submitted');

      const res = await post(id, 'approve', { version: view.intake.submittedVersion });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toEqual([
        { key: 'C1', changeRequestId: expect.any(String), started: false },
      ]);
      const crId = res.body.data[0].changeRequestId as string;
      expect(await getChangeRequestService().findById(crId)).toMatchObject({
        status: 'draft',
        startedBy: null,
        featureBranchName: null,
      });
      expect((await detail(id)).changeRequests).toMatchObject([
        { key: 'C1', changeRequestId: crId, startedAt: null },
      ]);
    });

    // The work item's files beside the code (_plans/target-chat-and-attachments.md, 2.5): written by
    // the checkout, named in the prompt — the hosted Claude Code analyst sees the image.
    it('writes the work item’s files beside the code and names them in the prompt', async () => {
      const file = await getAttachments().upload(person('ops@example.com'), {
        customerId,
        filename: 'the picker.png',
        contentType: 'image/png',
        content: Buffer.from('89504e470d0a1a0a00000000', 'hex'),
      });
      const item = await createWorkItem({
        description: `Every invoice shows the customer's VAT number.\n\n![the picker](attachment:${file.id})`,
        attachmentIds: [file.id],
      });
      const { id, key } = await hosted(item.id);
      const name = `${file.id.slice(0, 8)}-the-picker.png`;
      expect(h.intake.checkouts.files.get(id)?.map((f) => f.name)).toEqual([name]);
      const prompt = h.intake.sessions.lastOpen(key).params.initialPrompt;
      expect(prompt).toContain(`- the picker.png at \`_attachments/${name}\`\n`);
      expect(prompt).toContain('the picker (attached)');
      expect(prompt).not.toContain('cannot see');
    });

    it('an answer given while the session is parked opens it again with the answer', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      const asked = h.intake.sessions.call(key, 'ask_owner', {
        questions: [question('Where does the VAT number go?')],
      });
      await vi.waitFor(async () => {
        expect((await detail(id)).intake.status).toBe('asking');
      });
      await h.intake.sessions.park(key, 'idle');
      expect(await asked).toMatchObject({ pausing: true });
      expect(h.intake.checkouts.released).toContain(id);

      const res = await post(id, 'answers', {
        answers: [{ questionId: 'Q1', optionId: 'b' }],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(204);
      // The base re-opens in the background (03, 1.1): answered before the open ends.
      await vi.waitFor(() => {
        expect(h.intake.sessions.opened).toHaveLength(2);
      });
      const reopened = h.intake.sessions.lastOpen(key).params.initialPrompt;
      expect(reopened).toContain('The owner answered');
      expect(reopened).toContain('In the footer');
      expect(h.intake.sessions.answered).toEqual([]);
    });

    // 03, 1.1 (intended change): the base holds and flushes, not intake. Still exactly one send,
    // now also with several messages and a System's among them; each is in the transcript at
    // once, held, with nothing sent before the answers.
    it('a message written while a batch waits reaches the analyst with its answers', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      const asked = h.intake.sessions.call(key, 'ask_owner', {
        questions: [question('Where does the VAT number go?')],
      });
      await vi.waitFor(async () => {
        expect((await detail(id)).intake.status).toBe('asking');
      });
      const wrote = await post(id, 'messages', { text: 'Also on the credit notes' });
      expect(wrote.status).toBe(204);
      const again = await post(id, 'messages', { text: 'And the reminders' });
      expect(again.status).toBe(204);
      await getIntakeActions().message(id, customerId, 'From the ops bot', 'system:ops');
      expect(h.intake.sessions.sent).toEqual([]);
      const held = (await getAgentSessionLog().readLatest(key, 200)).flatMap((e) =>
        e.kind === 'owner.text' ? [[e.text, e.by, e.held]] : [],
      );
      expect(held).toEqual([
        [
          'Also on the credit notes',
          'anonymous',
          { reason: 'questions', batchRefId: expect.any(String) },
        ],
        ['And the reminders', 'anonymous', { reason: 'questions', batchRefId: expect.any(String) }],
        ['From the ops bot', 'system:ops', { reason: 'questions', batchRefId: expect.any(String) }],
      ]);

      await post(id, 'answers', { answers: [{ questionId: 'Q1', optionId: 'a' }] });
      await asked;
      expect(h.intake.sessions.sent).toEqual([
        {
          key,
          text: [
            'While you waited, the owner wrote:',
            '- Also on the credit notes',
            '- And the reminders',
            '- From the ops bot',
          ].join('\n'),
          queue: true,
          priority: 'next',
        },
      ]);
    });

    // 03, 1.1: a batch parked with messages held: the answers re-open the session with the
    // answers and the held messages in its first prompt, sent once, never again after.
    it('a parked batch re-opens with its answers and the held message, sent once', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      const asked = h.intake.sessions.call(key, 'ask_owner', {
        questions: [question('Where does the VAT number go?')],
      });
      await vi.waitFor(async () => {
        expect((await detail(id)).intake.status).toBe('asking');
      });
      expect((await post(id, 'messages', { text: 'Also on the credit notes' })).status).toBe(204);
      await h.intake.sessions.park(key, 'idle');
      await asked;

      expect(
        (await post(id, 'answers', { answers: [{ questionId: 'Q1', optionId: 'b' }] })).status,
      ).toBe(204);
      await vi.waitFor(() => {
        expect(h.intake.sessions.opened).toHaveLength(2);
      });
      const first = h.intake.sessions.lastOpen(key).params.initialPrompt;
      expect(first).toContain('The owner answered Q1–Q1');
      expect(first).toContain('In the footer');
      expect(first).toContain('While you waited, the owner wrote:\n- Also on the credit notes');
      expect(h.intake.sessions.sent).toEqual([]);
      expect(h.intake.sessions.answered).toEqual([]);
    });

    it('skip ends a waiting batch with the message and no answers', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      const asked = h.intake.sessions.call(key, 'ask_owner', {
        questions: [question('Where does the VAT number go?')],
      });
      await vi.waitFor(async () => {
        expect((await detail(id)).intake.status).toBe('asking');
      });
      const res = await post(id, 'skip', { text: 'Use your judgement' });
      expect(res.status, JSON.stringify(res.body)).toBe(204);
      expect(await asked).toMatchObject({ skipped: true });
      const none = await post(id, 'skip', { text: 'Again' });
      expect(none.status).toBe(409);
      expect(none.body.error.code).toBe('NO_BATCH_WAITING');
    });

    it('an incomplete batch is refused', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      void h.intake.sessions.call(key, 'ask_owner', {
        questions: [question('Where does the VAT number go?'), question('Which label?')],
      });
      await vi.waitFor(async () => {
        expect((await detail(id)).intake.status).toBe('asking');
      });
      const res = await post(id, 'answers', { answers: [{ questionId: 'Q1', optionId: 'a' }] });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('ANSWERS_INCOMPLETE');
      expect(res.body.error.details.missing).toEqual(['Q2']);
      // 03, 1.1: refused before the echo — no answer in the transcript, the batch still waits,
      // nothing told to the analyst.
      const events = await getAgentSessionLog().readLatest(key, 200);
      expect(events.filter((e) => e.kind === 'owner.answer')).toEqual([]);
      expect((await detail(id)).intake.status).toBe('asking');
      expect(h.intake.sessions.answered).toEqual([]);
      expect(h.intake.sessions.sent).toEqual([]);
    });

    it('a changed answer or a comment after submit returns it to drafting', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      const asked = h.intake.sessions.call(key, 'ask_owner', {
        questions: [question('Where does the VAT number go?')],
      });
      await vi.waitFor(async () => {
        expect((await detail(id)).intake.status).toBe('asking');
      });
      await post(id, 'answers', { answers: [{ questionId: 'Q1', optionId: 'a' }] });
      await asked;
      await h.intake.sessions.call(key, 'record_decision', {
        decisions: [
          {
            id: 'D1',
            decision: 'Where the VAT number goes',
            chosen: 'Under the address',
            reason: 'The owner chose it',
            source: 'owner',
            questionId: 'Q1',
          },
        ],
      });
      const submit = async () => {
        const decisions = (await detail(id)).decisions;
        await h.intake.sessions.call(key, 'submit_proposal', {
          ...(await proposalFor(item.id)),
          decisions,
        });
      };
      await submit();
      expect((await detail(id)).intake.status).toBe('submitted');

      const changed = await request(h.app)
        .put(`/api/cr-intake/intakes/${id}/answers/Q1`)
        .send({ customerId, answer: { optionId: 'b' } });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
      expect(changed.body.data).toMatchObject({ answer: { optionId: 'b' }, history: [{}] });
      expect((await detail(id)).intake.status).toBe('drafting');
      expect(h.intake.sessions.sent.at(-1)?.text).toContain(
        'The owner changed Q1 from "Under the address" to "In the footer"',
      );
      const approve = await post(id, 'approve', { version: 1 });
      expect(approve.status).toBe(409);
      expect(approve.body.error.code).toBe('NOT_SUBMITTED');

      await submit();
      const comment = await post(id, 'comments', { anchor: 'C1.scope', text: 'Credit notes too' });
      expect(comment.status).toBe(201);
      expect(comment.body.data).toMatchObject({ anchor: 'C1.scope', text: 'Credit notes too' });
      expect((await detail(id)).intake.status).toBe('drafting');
      expect(h.intake.sessions.sent.at(-1)?.text).toContain(
        'The owner commented on C1.scope: "Credit notes too"',
      );
    });

    it.each([
      'update_proposal',
      'record_decision',
    ])('a message after submit keeps it approvable until the analyst revises it with %s', async (tool) => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      const proposal = await proposalFor(item.id);
      await h.intake.sessions.call(key, 'submit_proposal', proposal);

      await getIntakeActions().message(id, customerId, 'Why is it my turn?', 'system:ops');
      expect(h.intake.sessions.sent.at(-1)?.text).toContain('Why is it my turn?');
      expect((await detail(id)).intake.status).toBe('submitted');

      await h.intake.sessions.call(
        key,
        tool,
        tool === 'update_proposal'
          ? { understood: ['Revised'] }
          : {
              decisions: [
                {
                  id: 'D9',
                  decision: 'Wording',
                  chosen: 'Plain',
                  reason: 'The owner asked',
                  source: 'default',
                },
              ],
            },
      );
      expect((await detail(id)).intake.status).toBe('drafting');
      const refused = await post(id, 'approve', { version: 1 });
      expect(refused.body.error.code).toBe('NOT_SUBMITTED');
    });

    it('a message after submit does not stop the approve', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      await h.intake.sessions.call(key, 'submit_proposal', await proposalFor(item.id));
      await getIntakeActions().message(id, customerId, 'I approve', 'system:ops');
      const approve = await post(id, 'approve', { version: 1 });
      expect(approve.status, JSON.stringify(approve.body)).toBeLessThan(300);
      expect((await detail(id)).intake.status).toBe('approved');
    });

    it('after a restart, an intake whose turn it is opens again on its own', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      await h.intake.sessions.call(key, 'update_proposal', { understood: ['A draft'] });
      await h.intake.sessions.park(key, 'restart');
      expect(h.intake.sessions.opened).toHaveLength(2);
      expect(h.intake.sessions.lastOpen(key).params.initialPrompt).toContain(
        'The session restarted',
      );
      expect((await detail(id)).intake.status).toBe('drafting');
    });

    it('serves the session transcript, how far each base moved, and resumes a parked turn', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);

      const events = await request(h.app).get(
        `/api/cr-intake/intakes/${id}/session/events?customerId=${customerId}`,
      );
      expect(events.status, JSON.stringify(events.body)).toBe(200);
      expect(events.body.data).toMatchObject({ ticketId: key, events: [] });

      const moved = await request(h.app).get(
        `/api/cr-intake/intakes/${id}/behind?customerId=${customerId}`,
      );
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      expect(moved.body.data).toEqual([{ repositoryId, commits: 0 }]);

      await h.intake.sessions.park(key, 'idle');
      const resumed = await post(id, 'resume');
      expect(resumed.status, JSON.stringify(resumed.body)).toBe(204);
      expect(h.intake.sessions.lastOpen(key).params.initialPrompt).toContain('The person is back');
    });

    it('cancel closes the session and releases the checkouts', async () => {
      const item = await createWorkItem();
      const { id, key } = await hosted(item.id);
      const res = await post(id, 'cancel');
      expect(res.status).toBe(204);
      expect(h.intake.sessions.closed).toContain(key);
      expect(h.intake.checkouts.released).toContain(id);
      expect((await detail(id)).intake.status).toBe('cancelled');
      // Its work item takes a new intake.
      expect((await start(item.id)).status).toBe(201);
    });
  });

  describe('an Epic', () => {
    it('approve creates every change request, starts none of them, and keeps the plan', async () => {
      const second = secondRepository();
      const epic = await createEpic([projectId, second.projectId]);
      const id = await submittedHeadless(epic.id);
      const view = await detail(id);
      expect(view.intake).toMatchObject({ kind: 'epic', status: 'submitted' });
      expect(view.proposal?.proposal.changeRequests.map((cr) => [cr.key, cr.after])).toEqual([
        ['C1', []],
        ['C2', ['C1']],
      ]);

      const res = await post(id, 'approve', { version: 1 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      // Plan step 1.8: approving an Epic's plan no longer starts its first wave (C1); only the
      // Dispatcher or a person starts it, so overlapping ones in one wave wait like any others.
      expect(res.body.data).toMatchObject([
        { key: 'C1', started: false },
        { key: 'C2', started: false },
      ]);
      expect(h.store.startedWorkflows.size).toBe(0);
      const [c1, c2] = res.body.data as { changeRequestId: string }[];
      for (const made of [c1, c2]) {
        expect(await getChangeRequestService().findById(made?.changeRequestId ?? '')).toMatchObject(
          { status: 'draft', startedBy: null },
        );
      }
      expect((await detail(id)).changeRequests.map((cr) => cr.startedAt)).toEqual([null, null]);
      const plan = await getWorkItemChangeRequests().planOf(epic.id);
      expect(plan?.plan.waves.map((wave) => wave.changeRequests)).toEqual([
        [c1?.changeRequestId],
        [c2?.changeRequestId],
      ]);
      const links = await getWorkItemChangeRequests().ofWorkItem(epic.id, EVERYONE);
      expect(links.map((link) => [link.changeRequestId, link.after])).toEqual([
        [c1?.changeRequestId, []],
        [c2?.changeRequestId, [c1?.changeRequestId]],
      ]);
    });

    // _plans/high-level-design/plan.md, 5.3: the Null agent's plan carries its high-level design,
    // and approving keeps it with the plan, the components' kinds too.
    it("approve stores the Null plan's high-level design and each component's kind", async () => {
      const second = secondRepository();
      const epic = await createEpic([projectId, second.projectId]);
      const id = await submittedHeadless(epic.id);
      const proposed = (await detail(id)).proposal?.proposal.epicPlan;
      expect(proposed?.highLevel).toMatchObject({
        profile: { shape: 'system', scale: 'medium' },
        views: [{ kind: 'change_map' }, { kind: 'flow' }],
      });

      expect((await post(id, 'approve', { version: 1 })).status).toBe(200);
      const stored = await getWorkItemChangeRequests().planOf(epic.id);
      expect(stored?.plan['highLevel']).toEqual(proposed?.highLevel);
      expect(
        (stored?.plan['components'] as { key: string; kind?: string }[]).map((c) => [
          c.key,
          c.kind,
        ]),
      ).toEqual([
        ['K1', 'service'],
        ['K2', 'service'],
      ]);
    });

    // 5.2: a new Epic plan without a high-level design, or a component without its kind, is
    // refused at the gate, and the analyst is told exactly what to add.
    it('a new Epic plan without a high-level design is refused, saying what to add', async () => {
      const second = secondRepository();
      const epic = await createEpic([projectId, second.projectId]);
      const { id, key } = await hosted(epic.id);
      const workItem = await getWorkItemReader().get(customerId, epic.id, EVERYONE);
      if (workItem === null) throw new Error('no work item');
      const proposal = nullProposal('epic_two_crs', workItem);
      const plan = proposal.epicPlan;
      if (plan === undefined) throw new Error('no plan');
      const { highLevel } = plan;
      delete plan.highLevel;
      const [first] = plan.components;
      if (first !== undefined) delete first.kind;

      const refused = h.intake.sessions.call(key, 'submit_proposal', { ...proposal });
      await expect(refused).rejects.toThrow('Add epicPlan.highLevel');
      await expect(h.intake.sessions.call(key, 'submit_proposal', { ...proposal })).rejects.toThrow(
        "K1 (Part 1 of E-1) has no kind. Set each one's kind to its runtime role",
      );
      expect((await detail(id)).intake.status).not.toBe('submitted');

      // With both, it is accepted.
      plan.highLevel = highLevel;
      if (first !== undefined) first.kind = 'service';
      await h.intake.sessions.call(key, 'submit_proposal', { ...proposal });
      expect((await detail(id)).intake).toMatchObject({ status: 'submitted', verdict: 'proceed' });
    });

    // Plan step 1.8: approval starts no Epic's change request at all now, so what this pins is the
    // later start through the chain, with the note, once the earlier work item is Done.
    it('an Epic after an open work item: its first wave starts through the chain, with the note, once that is Done (stage 4, 7a)', async () => {
      const second = secondRepository();
      const before = await createWorkItem({
        kind: 'bug',
        title: 'Login fails',
        expected: 'It logs in',
      });
      const epic = await createEpic([projectId, second.projectId]);
      const ordered = await request(h.app)
        .put(`/api/work-items/${epic.id}/after/${before.id}`)
        .send({ customerId, note: 'After the login is fixed' });
      expect(ordered.status, JSON.stringify(ordered.body)).toBe(200);
      const id = await submittedHeadless(epic.id);

      const res = await post(id, 'approve', { version: 1 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject([
        { key: 'C1', started: false },
        { key: 'C2', started: false },
      ]);
      expect(h.store.startedWorkflows.size).toBe(0);
      const [c1, c2] = res.body.data as { changeRequestId: string }[];
      for (const made of [c1, c2]) {
        expect(await getChangeRequestService().findById(made?.changeRequestId ?? '')).toMatchObject(
          { status: 'draft', startedBy: null, featureBranchName: null },
        );
      }
      const view = await detail(id);
      expect(view.intake.status).toBe('approved');
      expect(view.changeRequests.map((cr) => cr.startedAt)).toEqual([null, null]);

      // Once the earlier work item is Done, the first wave's turn has come: it starts through
      // the chain, carrying the note.
      const current = await request(h.app).get(
        `/api/work-items/${before.id}?customerId=${customerId}`,
      );
      const done = await request(h.app)
        .patch(`/api/work-items/${before.id}/status`)
        .send({ customerId, status: 'done', updatedAt: current.body.data.updatedAt });
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      const started = await request(h.app).post(
        `/api/work-items/change-requests/${c1?.changeRequestId ?? ''}/start?customerId=${customerId}`,
      );
      expect(started.status, JSON.stringify(started.body)).toBe(202);
      expect(
        (await getChangeRequestService().findById(c1?.changeRequestId ?? ''))?.carried,
      ).toMatchObject([
        {
          from: { kind: 'work_item', id: before.id, displayNumber: before.displayNumber },
          note: 'After the login is fixed',
          changeRequests: [],
        },
      ]);
    });

    it('a later intake on the Epic starts with the owner decisions of the earlier one and its plan', async () => {
      const second = secondRepository();
      const epic = await createEpic([projectId, second.projectId]);
      const first = await submittedHeadless(epic.id);
      await h.intake.store.upsertDecisions(first, [
        {
          id: 'D9',
          decision: 'Refunds go back to the card',
          chosen: 'The card it was paid with',
          reason: 'The owner said so',
          source: 'owner',
        },
      ]);
      expect((await post(first, 'approve', { version: 1 })).status).toBe(200);

      const res = await startWith(epic.id, {
        assignments: [{ activityType: 'cr_intake', agentId: HOSTED_AGENT }],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const later = res.body.data as IntakeRow;
      expect(later.number).toBe(2);
      const decisions = (await detail(later.id)).decisions;
      expect(decisions).toContainEqual(
        expect.objectContaining({ source: 'carried', decision: 'Refunds go back to the card' }),
      );
      const prompt = h.intake.sessions.lastOpen(`cr-intake:${later.id}`).params.initialPrompt;
      expect(prompt).toContain('Refunds go back to the card');
      expect(prompt).toContain('The Epic’s plan as it stands');
      expect(prompt).toContain('## Change requests it already has');
    });

    it('continue as an Epic: the work item made an Epic, its new repository checked out, run again', async () => {
      const second = secondRepository();
      const item = await createWorkItem();
      const id = await submittedHeadless(item.id, { nullScenario: 'needs_epic' });
      expect((await detail(id)).intake.verdict).toBe('needs_epic');

      const early = await post(id, 'continue-as-epic');
      expect(early.status).toBe(409);
      expect(early.body.error.code).toBe('NOT_AN_EPIC_YET');

      const current = await request(h.app).get(
        `/api/work-items/${item.id}?customerId=${customerId}`,
      );
      const converted = await request(h.app)
        .post(`/api/work-items/${item.id}/convert-to-epic`)
        .send({
          customerId,
          projectIds: [second.projectId],
          updatedAt: current.body.data.updatedAt,
        });
      expect(converted.status, JSON.stringify(converted.body)).toBe(200);

      const res = await post(id, 'continue-as-epic');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data).toMatchObject({ kind: 'epic' });
      expect(Object.keys(res.body.data.pinned as Record<string, string>).toSorted(byText)).toEqual(
        [repositoryId, second.repositoryId].toSorted(byText),
      );
      await h.intake.launcher.settled();
      const view = await detail(id);
      expect(view.intake).toMatchObject({ kind: 'epic', status: 'submitted', verdict: 'proceed' });
      expect(view.proposal?.proposal.epicPlan).toBeDefined();
      expect(view.proposal?.version).toBe(2);
    });
  });

  describe('verdicts that create nothing', () => {
    it('close ends a needs_epic intake; a proceed one is not closed', async () => {
      const item = await createWorkItem();
      const proceed = await submittedHeadless(item.id);
      const refused = await post(proceed, 'close');
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('IS_PROCEED');
      await post(proceed, 'cancel');

      // Two repositories of the customer's: one the work item names, one it
      // does not.
      const needsEpic = await submittedHeadless(item.id, { nullScenario: 'needs_epic' });
      const view = await detail(needsEpic);
      expect(view.intake).toMatchObject({ status: 'submitted', verdict: 'needs_epic' });
      const approve = await post(needsEpic, 'approve', { version: 1 });
      expect(approve.status).toBe(409);
      expect(approve.body.error.code).toBe('NOT_PROCEED');
      const closed = await post(needsEpic, 'close');
      expect(closed.status, JSON.stringify(closed.body)).toBe(200);
      expect(closed.body.data).toMatchObject({ status: 'closed' });
      expect(h.store.changeRequests.size).toBe(0);
    });
  });
});
