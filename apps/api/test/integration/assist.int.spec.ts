// Ask through `POST /api/assist`, on the harness as wiring registers it (merged from
// assist-intake-and-plain, assist-work-item and cr-assist-conversation):
//
// - "Ask about this intake" and plain "Ask" (_plans/intake-reruns-and-ask-about-intake.md, 6.1 and
//   6.2): the intake start reads a real (fake-store) intake through `intakeAskFacts` — its
//   customer, "<work item> intake 1", its verdict and the person's shape in the prompt — and plain
//   Ask runs under the person's only customer. Each is its own conversation and session beside the
//   other.
// - "Ask about this work item": the `work_item` start reads a real (fake-store) work item through
//   `workItemAskFacts` — its customer, "RQ-n <title>", that it is groomed for as long as it lives —
//   and is its own conversation beside the work item's other Asks; opening it again is the same
//   conversation.
// - "Ask about this CR" while its architect runs (formerly the web e2e `cr-assist.spec.ts` "asking
//   while the architect runs leaves the run alone"): the person's Ask on a change request whose
//   solution architect is in progress takes their question to the assistant's session, and nothing
//   about the run moves — the change request's status is the same, the architect's record still
//   runs, no record is added, and nothing is sent to its workflow (no signal, update, start, cancel
//   or terminate). The assistant's answer in the window, and the run thread on the step card, are
//   the web's (`AskView.spec.tsx`, `RunThread.spec.tsx`).

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const ADA = { 'x-test-user': 'ada@example.com' };
const ARCHITECT = 'solution_architect';
const QUESTION = 'What is going on with this one?';

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

// A harness with the hosted agent assigned to Ask for the customer.
async function assistHarness(): Promise<TestHarness> {
  const h = buildTestApp();
  const assigned = await request(h.app).put('/api/activity-assignments').set(ADA).send({
    activityType: 'assist',
    scopeLevel: 'customer',
    scopeId: customerId,
    agentId: HOSTED_AGENT,
  });
  expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
  return h;
}

describe('Ask about this intake, and plain Ask', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = await assistHarness();
  });

  afterEach(async () => {
    await h.intake.launcher.settled();
    resetAllPorts();
  });

  // A headless intake on the Null agent, submitted with an Epic suggested.
  const submittedNeedsEpic = async () => {
    const item = await request(h.app)
      .post('/api/work-items')
      .set(ADA)
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'Audit export',
        description: 'Export the audit trail for an auditor.',
        acceptanceCriteria: 'The export has every event',
        projectIds: [projectId],
      });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    const started = await request(h.app)
      .post('/api/dev/cr-intake/intakes')
      .set(ADA)
      .send({
        customerId,
        workItemId: item.body.data.id,
        stepParameters: { nullScenario: 'needs_epic' },
      });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    await h.intake.launcher.settled();
    const id = (started.body.data as { id: string }).id;
    const intake = await h.intake.store.get(id);
    expect(intake?.status).toBe('submitted');
    return { id, workItemRef: intake?.workItemRef ?? '' };
  };

  it('opens on the intake, under its customer, named by its work item, the shape the person’s', async () => {
    const { id, workItemRef } = await submittedNeedsEpic();
    const opened = await request(h.app)
      .post('/api/assist')
      .set(ADA)
      .send({ kind: 'intake', subjectId: id });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const conversation = opened.body.data as {
      id: string;
      sessionKey: string;
      type: string;
      customerId: string;
      ref: Record<string, unknown>;
    };
    expect(conversation).toMatchObject({
      purpose: 'assist',
      type: 'intake',
      customerId,
      ref: {
        kind: 'intake',
        subjectId: id,
        name: `${workItemRef} intake 1`,
        title: `Ask about ${workItemRef} intake 1`,
        intakeNumber: 1,
      },
    });
    const { params } = h.intake.sessions.lastOpen(conversation.sessionKey);
    expect(params.systemPromptAppend).toContain(`act on ${workItemRef} intake 1 (intake id ${id})`);
    expect(params.systemPromptAppend).toContain(
      'the analyst suggests an Epic (verdict needs_epic)',
    );
    expect(params.systemPromptAppend).toContain('The person has not decided it yet.');

    // A second open is the same conversation.
    const again = await request(h.app)
      .post('/api/assist')
      .set(ADA)
      .send({ kind: 'intake', subjectId: id });
    expect(again.body.data.id).toBe(conversation.id);
  });

  it('an intake that is not there is 404', async () => {
    const opened = await request(h.app)
      .post('/api/assist')
      .set(ADA)
      .send({ kind: 'intake', subjectId: '00000000-0000-4000-8000-0000000000e9' });
    expect(opened.status).toBe(404);
  });

  it('plain Ask runs under the person’s only customer, its own conversation beside the intake’s', async () => {
    const { id } = await submittedNeedsEpic();
    const about = await request(h.app)
      .post('/api/assist')
      .set(ADA)
      .send({ kind: 'intake', subjectId: id });
    const plain = await request(h.app).post('/api/assist').set(ADA).send({ kind: 'ask' });
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    expect(plain.body.data).toMatchObject({
      type: 'ask',
      customerId,
      ref: { kind: 'ask', name: 'Ask', title: 'Ask' },
    });
    expect(plain.body.data.id).not.toBe(about.body.data.id);
    expect(plain.body.data.sessionKey).not.toBe(about.body.data.sessionKey);
  });
});

describe('Ask about this work item', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = await assistHarness();
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('opens on the work item, under its customer, named by its number and title', async () => {
    const item = await request(h.app)
      .post('/api/work-items')
      .set(ADA)
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'Audit export',
        description: 'Export the audit trail for an auditor.',
        acceptanceCriteria: 'The export has every event',
        projectIds: [projectId],
      });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    const { id, displayNumber } = item.body.data as { id: string; displayNumber: string };

    const opened = await request(h.app)
      .post('/api/assist')
      .set(ADA)
      .send({ kind: 'work_item', subjectId: id });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const conversation = opened.body.data as { id: string; sessionKey: string };
    expect(opened.body.data).toMatchObject({
      purpose: 'assist',
      type: 'work_item',
      customerId,
      ref: {
        kind: 'work_item',
        subjectId: id,
        name: `${displayNumber} Audit export`,
        title: `Ask about ${displayNumber}`,
        workItemId: id,
        workItemRef: displayNumber,
      },
    });
    const { params } = h.intake.sessions.lastOpen(conversation.sessionKey);
    expect(params.systemPromptAppend).toContain(
      `act on Request ${displayNumber} "Audit export" (work item id ${id})`,
    );
    expect(params.systemPromptAppend).toContain('groomed for as long as it lives');

    const again = await request(h.app)
      .post('/api/assist')
      .set(ADA)
      .send({ kind: 'work_item', subjectId: id });
    expect(again.body.data.id).toBe(conversation.id);
  });

  it('a work item that is not there is 404', async () => {
    const opened = await request(h.app)
      .post('/api/assist')
      .set(ADA)
      .send({ kind: 'work_item', subjectId: '00000000-0000-4000-8000-0000000000e9' });
    expect(opened.status).toBe(404);
  });
});

describe('Ask about this CR while its architect runs', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = await assistHarness();
  });

  afterEach(() => {
    resetAllPorts();
  });

  // A change request in design, its architect's record in progress.
  async function architectRunning(): Promise<{ crId: string; recordId: string }> {
    const cr = await seedChangeRequest(h, { title: 'The architect runs', status: 'design' });
    const recordId = randomUUID();
    const now = new Date();
    h.store.activityRecords.set(recordId, {
      id: recordId,
      changeRequestId: cr.id,
      phaseId: null,
      activityType: ARCHITECT,
      agentId: null,
      status: 'in_progress',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: {},
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-architect',
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    return { crId: cr.id, recordId };
  }

  // What the run is: the CR's status, its records, and what its workflow was sent.
  async function runOf(crId: string) {
    const read = await request(h.app).get(`/api/change-requests/${crId}`).set(ADA);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const workflowId = `cr-${crId}`;
    return {
      status: (read.body.data as { status: string }).status,
      records: [...h.store.activityRecords.values()]
        .filter((r) => r.changeRequestId === crId)
        .map((r) => ({ id: r.id, activityType: r.activityType, status: r.status })),
      signals: h.store.sentSignals.filter((s) => s.workflowId === workflowId),
      updates: h.store.sentUpdates.filter((u) => u.workflowId === workflowId),
      started: h.store.startedWorkflows.has(workflowId),
      cancelled: h.store.cancelledWorkflows.has(workflowId),
      terminated: (h.store.terminatedWorkflows ?? []).filter((t) => t.workflowId === workflowId),
    };
  }

  it('asking while the architect runs leaves the run alone', async () => {
    const { crId, recordId } = await architectRunning();
    const before = await runOf(crId);
    expect(before.records.filter((r) => r.activityType === ARCHITECT)).toEqual([
      { id: recordId, activityType: ARCHITECT, status: 'in_progress' },
    ]);

    const opened = await request(h.app)
      .post('/api/assist')
      .set(ADA)
      .send({ kind: 'cr', subjectId: crId });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const conversation = opened.body.data as { id: string; sessionKey: string };
    await settle();

    const told = await request(h.app)
      .post(`/api/conversations/${conversation.id}/messages`)
      .set(ADA)
      .send({ text: QUESTION, context: {} });
    expect(told.status, JSON.stringify(told.body)).toBe(202);
    await settle();

    // The question reached the assistant's session: sent to the live one, or opened with it.
    const sessions = h.intake.sessions;
    const reached =
      sessions.sent.some((m) => m.key === conversation.sessionKey && m.text.includes(QUESTION)) ||
      sessions.lastOpen(conversation.sessionKey).params.initialPrompt.includes(QUESTION);
    expect(reached).toBe(true);

    // Nothing stopped, nothing parked: the step still runs, the change request has not moved.
    expect(await runOf(crId)).toEqual(before);
    expect(h.store.activityRecords.get(recordId)?.status).toBe('in_progress');
  });
});
