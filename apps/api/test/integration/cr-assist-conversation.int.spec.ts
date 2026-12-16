// "Ask about this CR" while its architect runs (formerly the web e2e `cr-assist.spec.ts` "asking
// while the architect runs leaves the run alone"), on the in-memory harness: the person's Ask on a
// change request whose solution architect is in progress takes their question to the assistant's
// session, and nothing about the run moves — the change request's status is the same, the
// architect's record still runs, no record is added, and nothing is sent to its workflow (no
// signal, update, start, cancel or terminate). The assistant's answer in the window, and the run
// thread on the step card, are the web's (`AskView.spec.tsx`, `RunThread.spec.tsx`).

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

const { customerId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const ADA = { 'x-test-user': 'ada@example.com' };
const ARCHITECT = 'solution_architect';
const QUESTION = 'What is going on with this one?';

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

describe('Ask about this CR while its architect runs', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = buildTestApp();
    const assigned = await request(h.app).put('/api/activity-assignments').set(ADA).send({
      activityType: 'assist',
      scopeLevel: 'customer',
      scopeId: customerId,
      agentId: HOSTED_AGENT,
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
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
