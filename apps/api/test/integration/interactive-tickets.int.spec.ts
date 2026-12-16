import { installProjectedInputUpdates } from '../_helpers/cr-state-controls.js';
import { installTicketWaitFixture } from '../_helpers/ticket-wait-fixture.js';
// Phase 9 — the ticket HTTP surface: GET single (CLI), GET open (panel), and
// the resolve endpoint (persist-then-signal, P9-D5). Exercises the in-memory
// harness; the FakeWorkflowEngine records signals so we can assert ordering.

import { interactiveTicketContextSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'operator' };
const CR_ID = '00000000-0000-4000-8000-00000000c001';

function seedTicket(harness: TestHarness, over: Partial<InteractiveTicketRow> = {}): string {
  const id = '00000000-0000-4000-8000-00000000aa01';
  const row: InteractiveTicketRow = {
    id,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'cr_reviewer',
    activityRecordId: 'rec-1',
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 7,
    crSlug: 'demo',
    repositoryId: 'repo-1',
    worktreePath: '/data/rogo/repos/repo-1/worktrees/cr-cr-1',
    branch: 'cr-demo',
    promptSeed: null,
    priorComments: [],
    stepKey: 'step-1/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
    ...over,
  };
  harness.store.interactiveTickets.set(row.id, row);
  // The announce step's record. The merge gate is a structured contract
  // (`cr_review@1`), and the scribe asks the record whether a session already
  // submitted a draft before falling back to the one-click payload — so the
  // record has to exist, with nothing on it.
  const now = new Date();
  harness.store.activityRecords.set(row.activityRecordId, {
    id: row.activityRecordId,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: row.activityType,
    agentId: null,
    status: 'waiting',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: { shape: 'human_task', summary: 'waiting', ticketId: id, waitingFor: 'x' },
    errorMessage: null,
    correlationId: 'corr-1',
    deliveredSha: null,
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  installTicketWaitFixture(harness.store, row);
  return id;
}

describe('interactive ticket routes', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('GET /interactive-tickets/:id returns the denormalized ticket', async () => {
    const id = seedTicket(harness);
    const res = await request(harness.app).get(`/api/interactive-tickets/${id}`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.worktreePath).toBe('/data/rogo/repos/repo-1/worktrees/cr-cr-1');
    expect(res.body.data.branch).toBe('cr-demo');
  });

  it('GET /interactive-tickets/:id is 409 once the ticket is not pending', async () => {
    const id = seedTicket(harness, { status: 'resolved', outcome: 'approved' });
    const res = await request(harness.app).get(`/api/interactive-tickets/${id}`).set(auth);
    expect(res.status).toBe(409);
  });

  // The step session's view renders itself from this (conversation-windows 3.4): the CR, the
  // activity, the record the ticket waits on — and it answers once the ticket is resolved too.
  it('GET /interactive-tickets/:id/context names the CR, activity and record, pending or not', async () => {
    const id = seedTicket(harness, { status: 'resolved', outcome: 'approved' });
    const res = await request(harness.app).get(`/api/interactive-tickets/${id}/context`).set(auth);
    expect(res.status).toBe(200);
    expect(interactiveTicketContextSchema.parse(res.body.data)).toEqual({
      id,
      changeRequestId: CR_ID,
      crNumber: 7,
      activityType: 'cr_reviewer',
      activityRecordId: 'rec-1',
      status: 'resolved',
    });
  });

  it('GET /change-requests/:id/tickets/open lists pending tickets', async () => {
    seedTicket(harness);
    const res = await request(harness.app)
      .get(`/api/change-requests/${CR_ID}/tickets/open`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].activityType).toBe('cr_reviewer');
  });

  it('interactive ticket on a GitHub repo carries the claude.ai/code deep link', async () => {
    harness.store.repositories.set('repo-gh', {
      id: 'repo-gh',
      projectId: TEST_IDS.projectId,
      name: 'gh repo',
      description: null,
      repoUrl: 'https://github.com/johann1120/rogo-mvp-test.git',
      defaultBranch: 'main',
      clonePath: 'c/p/_repos/rogo-mvp-test',
      settings: {},
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    // The link is HARNESS-gated (execution-profiles Phase 8): claude.ai/code
    // only drives Claude Code, so the activity has to resolve to that harness
    // for it to be offered. Assign the seeded interactive agent at repository
    // scope — the seeded default for a reviewing activity is the Null agent,
    // which runs no model at all.
    harness.store.activityAgents.set('aa-gh', {
      id: 'aa-gh',
      activityType: 'cr_reviewer',
      agentId: '00000000-0000-4000-8000-000000000030',
      scopeLevel: 'repository',
      scopeId: 'repo-gh',
      assuranceLevel: null,
      clientId: null,
      customerId: null,
      panelMemberIds: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    seedTicket(harness, { kind: 'user_session', repositoryId: 'repo-gh' });
    const res = await request(harness.app)
      .get(`/api/change-requests/${CR_ID}/tickets/open`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data[0].deepLink).toContain('https://claude.ai/code?');
    expect(res.body.data[0].deepLink).toContain('repositories=johann1120%2Frogo-mvp-test');
  });

  // The other half of the same gate: the same GitHub repo and the same ticket,
  // resolving to an agent that runs no model, gets NO hosted-session link.
  it('withholds the deep link when the activity runs no model', async () => {
    harness.store.repositories.set('repo-gh2', {
      id: 'repo-gh2',
      projectId: TEST_IDS.projectId,
      name: 'gh repo',
      description: null,
      repoUrl: 'https://github.com/johann1120/rogo-mvp-test.git',
      defaultBranch: 'main',
      clonePath: 'c/p/_repos/rogo-mvp-test',
      settings: {},
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    seedTicket(harness, { kind: 'user_session', repositoryId: 'repo-gh2' });
    const res = await request(harness.app)
      .get(`/api/change-requests/${CR_ID}/tickets/open`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data[0].deepLink).toBeNull();
  });

  it('human-kind ticket has no deep link', async () => {
    seedTicket(harness); // kind 'human'
    const res = await request(harness.app)
      .get(`/api/change-requests/${CR_ID}/tickets/open`)
      .set(auth);
    expect(res.body.data[0].deepLink).toBeNull();
  });

  it('resolve persists the outcome and signals the verdict to the workflow (Phase 9b)', async () => {
    const id = seedTicket(harness);
    const res = await request(harness.app)
      .post(`/api/change-requests/${CR_ID}/tickets/${id}/resolve`)
      .set(auth)
      .send({ outcome: 'approved' });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('resolved');
    // Inbox row marked resolved (read-model / audit).
    expect(harness.store.interactiveTickets.get(id)?.status).toBe('resolved');
    expect(harness.store.interactiveTickets.get(id)?.outcome).toBe('approved');
    // The verdict rides IN the signal payload (native human-in-the-loop).
    const signal = harness.store.sentUpdates.find((s) => s.workflowId === `cr-${CR_ID}`);
    expect(signal?.update).toBe('crInput');
    expect(signal?.args[0]).toMatchObject({ activityType: 'cr_reviewer', outcome: 'approved' });
  });

  it('resolve is 409 on a non-pending ticket (double-resolve guard)', async () => {
    const id = seedTicket(harness);
    await request(harness.app)
      .post(`/api/change-requests/${CR_ID}/tickets/${id}/resolve`)
      .set(auth)
      .send({ outcome: 'approved' });
    const second = await request(harness.app)
      .post(`/api/change-requests/${CR_ID}/tickets/${id}/resolve`)
      .set(auth)
      .send({ outcome: 'approved' });
    expect(second.status).toBe(409);
  });

  it('resolve is 400 when rejected without comments', async () => {
    const id = seedTicket(harness);
    const res = await request(harness.app)
      .post(`/api/change-requests/${CR_ID}/tickets/${id}/resolve`)
      .set(auth)
      .send({ outcome: 'rejected' });
    expect(res.status).toBe(400);
  });

  it('resolve is 404 when the ticket is not on the named CR', async () => {
    const id = seedTicket(harness, { changeRequestId: '00000000-0000-4000-8000-00000000c999' });
    const res = await request(harness.app)
      .post(`/api/change-requests/${CR_ID}/tickets/${id}/resolve`)
      .set(auth)
      .send({ outcome: 'approved' });
    expect(res.status).toBe(404);
  });
});
