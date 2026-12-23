// "Ask about this intake" and plain "Ask" through `POST /api/assist`
// (_plans/intake-reruns-and-ask-about-intake.md, 6.1 and 6.2), on the harness as wiring registers
// them: the intake start reads a real (fake-store) intake through `intakeAskFacts` — its customer,
// "<work item> intake 1", its verdict and the person's shape in the prompt — and plain Ask runs
// under the person's only customer. Each is its own conversation and session beside the other.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  askConversationOwner,
  getAttachments,
} from '../../src/work-tracking/core/ports/Attachments.port.js';
import {
  buildTestApp,
  resetAllPorts,
  siteFolderFiles,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const ADA = { 'x-test-user': 'ada@example.com' };
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

describe('Ask about this intake, and plain Ask', () => {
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

  it('plain Ask takes a pasted screenshot: linked to the Ask, copied into its folder, named in the turn, unlinked when it ends', async () => {
    const plain = await request(h.app).post('/api/assist').set(ADA).send({ kind: 'ask' });
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    const { id, sessionKey } = plain.body.data as { id: string; sessionKey: string };
    await h.intake.launcher.settled();
    const uploaded = await request(h.app)
      .post('/api/attachments')
      .query({ customerId, filename: 'screen.png', contentType: 'image/png' })
      .set(ADA)
      .set('content-type', 'application/octet-stream')
      .send(PNG);
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    const fileId = (uploaded.body as { data: { id: string } }).data.id;

    const told = await request(h.app)
      .post(`/api/conversations/${id}/messages`)
      .set(ADA)
      .send({ text: 'What is wrong on this screen?', attachmentIds: [fileId] });
    expect(told.status, JSON.stringify(told.body)).toBe(202);
    await h.intake.launcher.settled();

    const name = `${fileId.slice(0, 8)}-screen.png`;
    expect(siteFolderFiles).toEqual([{ conversationId: id, name, content: PNG }]);
    const owner = askConversationOwner(id);
    expect((await getAttachments().ofOwner(owner)).map((file) => file.id)).toEqual([fileId]);
    const { sessions } = h.intake;
    const given = [
      ...sessions.sent.filter((m) => m.key === sessionKey).map((m) => m.text),
      sessions.lastOpen(sessionKey).params.initialPrompt,
    ].find((text) => text.includes('What is wrong on this screen?'));
    expect(given).toContain('<files>');
    expect(given).toContain(`- ${name} (screen.png)`);

    const read = await request(h.app)
      .get(`/api/attachments/${fileId}`)
      .query({ customerId })
      .set(ADA);
    expect(read.status).toBe(200);

    const closed = await request(h.app).post(`/api/conversations/${id}/close`).set(ADA);
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(await getAttachments().ofOwner(owner)).toEqual([]);
  });
});
