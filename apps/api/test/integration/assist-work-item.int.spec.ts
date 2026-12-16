// "Ask about this work item" through `POST /api/assist`, on the harness as wiring registers it: the
// `work_item` start reads a real (fake-store) work item through `workItemAskFacts` — its customer,
// "RQ-n <title>", that it is groomed for as long as it lives — and is its own conversation beside the
// work item's other Asks; opening it again is the same conversation.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const ADA = { 'x-test-user': 'ada@example.com' };

describe('Ask about this work item', () => {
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
