// The base conversation's one route set (_plans/mvp-rework/02-base-conversation.md, A4) over the
// integration harness, with target chat — its first purpose — as the conversation: its sessions on
// the intake harness's recording host, the base wired over the same host and rows. Pinned:
//
//   - GET answers the base's view; an unknown id is 404
//   - a message is 202 with its outcome; the opener alone writes (403 NOT_OPENER); a context the
//     purpose cannot read is 422 INVALID_CONTEXT; a closed conversation is 409 CLOSED
//   - `priority` 'now' and 'next' reach the host as sent; omitted, target chat's default 'next'
//   - the transcript pages by seq
//   - answers: no open batch is 409 NO_OPEN_BATCH; empty answers skip the batch
//   - close: the opener's closes the row and ends its room; another person's is 403

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { stampSessionEvent } from '../../src/agent-execution/core/agent-sessions/session-event-envelope.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { registerConversationRoom } from '../../src/agent-execution/core/ports/ConversationRoom.port.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { customerId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const ADA = { 'x-test-user': 'ada@example.com' };
const BOB = { 'x-test-user': 'bob@example.com' };
const STATE = { title: '', severity: null, labels: [] };
const DESCRIPTOR = {
  version: 1,
  purpose: 'File a bug against the product.',
  fields: [
    { key: 'title', label: 'Title', kind: 'text', required: true, maxLength: 200 },
    { key: 'severity', label: 'Severity', kind: 'select', options: ['low', 'high'] },
    { key: 'labels', label: 'Labels', kind: 'tags' },
  ],
};

interface ChatWire {
  id: string;
  sessionKey: string;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

describe('/api/conversations', () => {
  let h: TestHarness;
  const endedRooms: string[] = [];

  beforeEach(() => {
    h = buildTestApp();
    endedRooms.length = 0;
    registerConversationRoom({
      attach: () => {
        // no relay here
      },
      endRoom: (key) => {
        endedRooms.push(key);
      },
    });
  });

  afterEach(() => {
    resetAllPorts();
  });

  async function chat(): Promise<ChatWire> {
    const assigned = await request(h.app).put('/api/activity-assignments').set(ADA).send({
      activityType: 'target_chat',
      scopeLevel: 'customer',
      scopeId: customerId,
      agentId: HOSTED_AGENT,
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    const res = await request(h.app)
      .post('/api/target-chats')
      .set(ADA)
      .send({
        type: 'form',
        ref: { customerId, formId: 'new-bug' },
        state: STATE,
        descriptor: DESCRIPTOR,
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as ChatWire;
  }

  function say(id: string, body: Record<string, unknown>, who = ADA) {
    return request(h.app)
      .post(`/api/conversations/${id}/messages`)
      .set(who)
      .send({ context: { state: STATE }, ...body });
  }

  it("answers the base's view, and 404 for an id no purpose has", async () => {
    const c = await chat();
    const res = await request(h.app).get(`/api/conversations/${c.id}`).set(BOB);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({
      id: c.id,
      purpose: 'target_chat',
      type: 'form',
      ref: { customerId, formId: 'new-bug' },
      customerId,
      openedBy: 'ada@example.com',
      state: 'open',
      sessionKey: c.sessionKey,
      live: false,
    });
    const missing = await request(h.app).get('/api/conversations/no-such-thing').set(ADA);
    expect(missing.status).toBe(404);
  });

  it('takes a message with 202 and its outcome; refuses another person, a bad context and a closed one', async () => {
    const c = await chat();
    const first = await say(c.id, { text: 'The login fails.', localId: 'l-1' });
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    expect(first.body.data).toEqual({ outcome: 'reopening' });
    await settle();
    expect(h.intake.sessions.lastOpen(c.sessionKey).params.initialPrompt).toContain(
      'The login fails.',
    );
    // The same localId again is a duplicate: not sent twice.
    const again = await say(c.id, { text: 'The login fails.', localId: 'l-1' });
    expect(again.body.data).toEqual({ outcome: 'duplicate' });
    expect(h.intake.sessions.sent).toEqual([]);

    const bob = await say(c.id, { text: 'Mine.' }, BOB);
    expect(bob.status).toBe(403);
    expect(bob.body.error.code).toBe('NOT_OPENER');
    const bad = await say(c.id, { text: 'x', context: { state: { title: 7 } } });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('INVALID_TARGET');
    const noContext = await request(h.app)
      .post(`/api/conversations/${c.id}/messages`)
      .set(ADA)
      .send({ text: 'x', context: 'not an object' });
    expect(noContext.status).toBe(422);
    expect(noContext.body.error.code).toBe('INVALID_CONTEXT');

    const closed = await request(h.app).post(`/api/conversations/${c.id}/close`).set(ADA);
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    const late = await say(c.id, { text: 'Still there?' });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('CLOSED');
  });

  it("sends 'now' and 'next' as asked, and target chat's default 'next' when omitted", async () => {
    const c = await chat();
    await say(c.id, { text: 'Open it.' });
    await settle();
    for (const priority of ['now', 'next', undefined] as const) {
      const res = await say(c.id, {
        text: `priority ${String(priority)}`,
        ...(priority !== undefined && { priority }),
      });
      expect(res.body.data).toEqual({ outcome: 'sent' });
    }
    expect(h.intake.sessions.sent.map((m) => m.priority)).toEqual(['now', 'next', 'next']);
  });

  it('pages the transcript by seq', async () => {
    const c = await chat();
    await say(c.id, { text: 'One.' });
    await settle();
    const all = await request(h.app).get(`/api/conversations/${c.id}/events`).set(ADA);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    const kinds = (all.body.data.events as { kind: string; seq: number }[]).map((e) => e.seq);
    expect(kinds).toEqual([1, 2, 3]);
    const after = await request(h.app).get(`/api/conversations/${c.id}/events?since=2`).set(ADA);
    expect((after.body.data.events as { seq: number }[]).map((e) => e.seq)).toEqual([3]);
    const page = await request(h.app).get(`/api/conversations/${c.id}/events?limit=1`).set(ADA);
    expect(page.body.data.hasMore).toBe(true);
  });

  it('answers: 409 with no open batch; empty answers skip every open question', async () => {
    const c = await chat();
    await say(c.id, { text: 'Open it.' });
    await settle();
    const none = await request(h.app)
      .post(`/api/conversations/${c.id}/answers`)
      .set(ADA)
      .send({ batchRefId: 'b-1', answers: [] });
    expect(none.status).toBe(409);
    expect(none.body.error.code).toBe('NO_OPEN_BATCH');

    await getAgentSessionLog().append(
      c.sessionKey,
      stampSessionEvent(
        {
          kind: 'agent.questions',
          actor: 'agent',
          refId: 'b-1',
          questions: [
            { id: 'q1', question: 'Which browser?' },
            { id: 'q2', question: 'Since?' },
          ],
          status: 'asked',
        },
        't1',
      ),
    );
    const skipped = await request(h.app)
      .post(`/api/conversations/${c.id}/answers`)
      .set(ADA)
      .send({ batchRefId: 'b-1', answers: [], skipReason: 'not now' });
    expect(skipped.status, JSON.stringify(skipped.body)).toBe(202);
    const events = await getAgentSessionLog().readLatest(c.sessionKey, 50);
    expect(events.find((e) => e.kind === 'owner.answer')).toMatchObject({
      questionBatchId: 'b-1',
      partial: false,
      answers: [
        { questionId: 'q1', text: 'Skipped: not now' },
        { questionId: 'q2', text: 'Skipped: not now' },
      ],
    });
    // The batch is closed: a second skip finds nothing open.
    const twice = await request(h.app)
      .post(`/api/conversations/${c.id}/answers`)
      .set(ADA)
      .send({ batchRefId: 'b-1', answers: [] });
    expect(twice.status).toBe(409);
  });

  it("closes on the opener's call and ends the room; another person's is 403", async () => {
    const c = await chat();
    await say(c.id, { text: 'Open it.' });
    await settle();
    const bob = await request(h.app).post(`/api/conversations/${c.id}/close`).set(BOB);
    expect(bob.status).toBe(403);
    expect(endedRooms).toEqual([]);
    const ada = await request(h.app).post(`/api/conversations/${c.id}/close`).set(ADA);
    expect(ada.status, JSON.stringify(ada.body)).toBe(200);
    expect(endedRooms).toEqual([c.sessionKey]);
    expect(h.intake.sessions.closed).toContain(c.sessionKey);
    expect(h.targetChats.conversations.get(c.id)).toMatchObject({
      state: 'closed',
      sessionOpen: false,
    });
    expect(h.targetChatFolders.folders.has(c.id)).toBe(false);
  });
});
