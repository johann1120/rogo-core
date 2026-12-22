// Target chat through its routes (_plans/target-chat-and-attachments.md, 3.5, 3.8), over the
// integration harness: the engine over its fakes, its sessions on the intake harness's recording
// host (`h.intake.sessions`), the agent resolved along the customer chain from the assignments the
// Execution page writes. Pinned here:
//
//   - the open: no hosted assistant (the harness's global Null agent) is 422 NO_AGENT and keeps
//     nothing; a hosted agent at customer scope opens a conversation with no session yet
//   - the first message opens the session (tools on server `target`, `propose` among them, the
//     read-only set); the next one is sent to the live session
//   - only its opener talks, decides and closes (403 NOT_OPENER); any person reads it
//   - a proposal made through the session's `propose` tool is read back with the conversation;
//     a decision per field, the same again 200, another 409 DECIDED_OTHERWISE, a field it does not
//     change 422 NOT_A_FIELD
//   - the transcript holds the person's `owner.text`
//   - a message's files are linked to the conversation and copied into its folder
//   - a close ends the session, unlinks the files and refuses the next message (409 CLOSED)
//   - a System is refused on every route; the join rule lets in the opener alone, while open
//   - malformed bodies and ids are 400; the work item target carries its read tools

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findSessionJoinRule } from '../../src/agent-execution/core/ports/SessionJoinRule.port.js';
import { SessionBusyError } from '../../src/agent-execution/infrastructure/agents/sessions/session-errors.js';
import { toolWireName } from '../../src/change-requests/core/structured-contract/index.js';
import { MOCKUP_GUIDE } from '../../src/work-tracking/core/domain/mockup.js';
import { getAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import { WIREFRAME_GUIDE } from '../../src/work-tracking/core/target-chat/targets/form.js';
import { storedMergeConflict } from '../_helpers/base-conflicts.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { customerId } = TEST_IDS;
// The harness's hosted Claude Code agent (auto_session, a model, subscription auth).
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const ADA = { 'x-test-user': 'ada@example.com' };
const BOB = { 'x-test-user': 'bob@example.com' };
const SYSTEM = { 'x-test-user': 'chat-bot-client@clients' };

const DESCRIPTOR = {
  version: 1,
  purpose: 'File a bug against the product.',
  fields: [
    { key: 'title', label: 'Title', kind: 'text', required: true, maxLength: 200 },
    { key: 'severity', label: 'Severity', kind: 'select', options: ['low', 'high'] },
    { key: 'labels', label: 'Labels', kind: 'tags' },
  ],
};
const STATE = { title: '', severity: null, labels: [] };

function openBody(over: Record<string, unknown> = {}) {
  return {
    type: 'form',
    ref: { customerId, formId: 'new-bug' },
    state: STATE,
    descriptor: DESCRIPTOR,
    ...over,
  };
}

interface ChatWire {
  id: string;
  sessionKey: string;
  state: string;
  proposals: {
    id: string;
    changes: Record<string, unknown>;
    status: string;
    decisions: { field: string; outcome: string }[];
  }[];
}

// The session opens after the 202, in the background (02, A4): wait for the host's open.
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

describe('target chat routes', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(() => {
    resetAllPorts();
  });

  // The assistant at the customer, as the Execution page assigns it.
  async function assignHosted(): Promise<void> {
    const res = await request(h.app).put('/api/activity-assignments').set(ADA).send({
      activityType: 'target_chat',
      scopeLevel: 'customer',
      scopeId: customerId,
      agentId: HOSTED_AGENT,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }

  async function open(over: Record<string, unknown> = {}): Promise<ChatWire> {
    const res = await request(h.app).post('/api/target-chats').set(ADA).send(openBody(over));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data as ChatWire;
  }

  async function tell(id: string, text: string, who = ADA, state: unknown = STATE) {
    return request(h.app).post(`/api/target-chats/${id}/messages`).set(who).send({ text, state });
  }

  async function opened(over: Record<string, unknown> = {}): Promise<ChatWire> {
    await assignHosted();
    const chat = await open(over);
    const told = await tell(chat.id, 'The login page fails on Safari.');
    expect(told.status, JSON.stringify(told.body)).toBe(202);
    await settle();
    return chat;
  }

  async function propose(key: string, changes: Record<string, unknown>): Promise<string> {
    const result = (await h.intake.sessions.call(key, 'propose', {
      changes,
      rationale: 'The person said Safari.',
    })) as { proposalId: string };
    return result.proposalId;
  }

  function decide(id: string, proposalId: string, body: Record<string, unknown>, who = ADA) {
    return request(h.app)
      .post(`/api/target-chats/${id}/proposals/${proposalId}/decisions`)
      .set(who)
      .send(body);
  }

  it('refuses the open with no hosted assistant assigned (the global Null agent): 422 NO_AGENT', async () => {
    const res = await request(h.app).post('/api/target-chats').set(ADA).send(openBody());
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.error.code).toBe('NO_AGENT');
    expect(h.targetChats.conversations.size).toBe(0);
    expect(h.intake.sessions.opened).toEqual([]);
  });

  it('opens a conversation on a hosted agent assigned at customer scope, with no session yet', async () => {
    await assignHosted();
    const chat = await open();
    expect(chat).toMatchObject({
      type: 'form',
      customerId,
      activityType: 'target_chat',
      agentId: HOSTED_AGENT,
      state: 'open',
      openedBy: 'ada@example.com',
      sessionKey: `target-chat:${chat.id}`,
      proposals: [],
    });
    expect(h.intake.sessions.opened).toEqual([]);
    expect(h.targetChats.conversations.get(chat.id)).toMatchObject({
      sessionOpen: false,
      descriptor: DESCRIPTOR,
      descriptorVersion: 1,
    });
  });

  it('opens the session on the first message, with `propose` on the target server; the next is sent to it', async () => {
    const chat = await opened();
    const session = h.intake.sessions.lastOpen(chat.sessionKey);
    expect(session).toMatchObject({
      key: chat.sessionKey,
      harness: 'claude_code',
      agentId: HOSTED_AGENT,
      params: {
        cwd: `/data/target-chat/${chat.id}`,
        model: 'claude-sonnet-5',
        authMode: 'subscription',
        settingSources: [],
        tools: ['Read', 'Grep', 'Glob'],
      },
    });
    expect(session.params.sessionTools?.serverName).toBe('target');
    expect(session.params.sessionTools?.tools.map((t) => t.name)).toEqual(['propose']);
    expect(session.params.allowedTools).toEqual(
      expect.arrayContaining([toolWireName('target', 'propose'), 'Read']),
    );
    expect(session.params.initialPrompt).toContain('The login page fails on Safari.');
    expect(session.params.initialPrompt).toContain('<target-state>');
    expect(session.params.systemPromptAppend).toContain('`severity`');
    expect(h.targetChats.conversations.get(chat.id)?.sessionOpen).toBe(true);

    const again = await tell(chat.id, 'Also on iOS.');
    expect(again.status, JSON.stringify(again.body)).toBe(202);
    expect(h.intake.sessions.opened).toHaveLength(1);
    // Intended change (02, A4): sent at target chat's default priority, 'next'.
    expect(h.intake.sessions.sent).toEqual([
      expect.objectContaining({ key: chat.sessionKey, priority: 'next' }),
    ]);
    expect(h.intake.sessions.sent[0]?.text).toContain('Also on iOS.');
  });

  it.each([
    'form',
    'merge_conflict',
  ])('%s keeps the wireframe guide in its session prompt', async (type) => {
    const formId = type === 'merge_conflict' ? (await storedMergeConflict(h)).id : 'screen-draft';
    const chat = await opened({
      type,
      ref: { customerId, formId },
      state: { description: null },
      descriptor: {
        version: 1,
        purpose: 'Discuss this screen.',
        fields: [{ key: 'description', label: 'Description', kind: 'markdown' }],
      },
    });
    const session = h.intake.sessions.lastOpen(chat.sessionKey);
    expect(session.params.systemPromptAppend).toContain(WIREFRAME_GUIDE);
    expect(session.params.systemPromptAppend).not.toContain('mockup_check');
  });

  it('lets only its opener talk, decide and close; any person reads it', async () => {
    const chat = await opened();
    const proposalId = await propose(chat.sessionKey, { title: 'Login fails on Safari' });

    const told = await tell(chat.id, 'Mine now.', BOB);
    expect(told.status).toBe(403);
    expect(told.body.error.code).toBe('NOT_OPENER');
    const decided = await decide(chat.id, proposalId, { field: 'title', outcome: 'accepted' }, BOB);
    expect(decided.status).toBe(403);
    expect(decided.body.error.code).toBe('NOT_OPENER');
    const closed = await request(h.app).delete(`/api/target-chats/${chat.id}`).set(BOB);
    expect(closed.status).toBe(403);
    expect(closed.body.error.code).toBe('NOT_OPENER');
    expect(h.targetChats.conversations.get(chat.id)?.state).toBe('open');

    const read = await request(h.app).get(`/api/target-chats/${chat.id}`).set(BOB);
    expect(read.status).toBe(200);
    expect(read.body.data.id).toBe(chat.id);
  });

  it('reads back a proposal made through the session, and keeps one decision per field', async () => {
    const chat = await opened();
    const proposalId = await propose(chat.sessionKey, {
      title: 'Login fails on Safari',
      severity: 'high',
    });
    expect(h.intake.sessions.emitted).toContainEqual({
      key: chat.sessionKey,
      event: expect.objectContaining({ kind: 'target.proposal', proposalId }),
    });

    const read = await request(h.app).get(`/api/target-chats/${chat.id}`).set(ADA);
    expect(read.status).toBe(200);
    expect(read.body.data.proposals).toEqual([
      expect.objectContaining({
        id: proposalId,
        conversationId: chat.id,
        changes: { title: 'Login fails on Safari', severity: 'high' },
        rationale: 'The person said Safari.',
        descriptorVersion: 1,
        seen: { title: '', severity: null },
        decisions: [],
        status: 'pending',
      }),
    ]);

    const accepted = await decide(chat.id, proposalId, { field: 'title', outcome: 'accepted' });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body.data).toMatchObject({
      status: 'pending',
      decisions: [{ field: 'title', outcome: 'accepted', decidedBy: 'ada@example.com' }],
    });
    const again = await decide(chat.id, proposalId, { field: 'title', outcome: 'accepted' });
    expect(again.status).toBe(200);
    expect(again.body.data.decisions).toHaveLength(1);
    const otherwise = await decide(chat.id, proposalId, { field: 'title', outcome: 'dismissed' });
    expect(otherwise.status).toBe(409);
    expect(otherwise.body.error.code).toBe('DECIDED_OTHERWISE');
    const notChanged = await decide(chat.id, proposalId, { field: 'labels', outcome: 'accepted' });
    expect(notChanged.status).toBe(422);
    expect(notChanged.body.error.code).toBe('NOT_A_FIELD');
    const unknown = await decide(chat.id, randomUUID(), { field: 'title', outcome: 'accepted' });
    expect(unknown.status).toBe(404);

    const last = await decide(chat.id, proposalId, { field: 'severity', outcome: 'dismissed' });
    expect(last.status).toBe(200);
    expect(last.body.data.status).toBe('decided');
    // Each written decision is told once into the session.
    const decidedEvents = h.intake.sessions.emitted.filter(
      (e) => e.event.kind === 'target.proposal.decided',
    );
    expect(decidedEvents).toHaveLength(2);
  });

  it('refuses a proposal that does not fit the form, and keeps nothing', async () => {
    const chat = await opened();
    await expect(propose(chat.sessionKey, { severity: 'medium' })).rejects.toThrow(
      /does not fit the target/,
    );
    await expect(propose(chat.sessionKey, { nope: 'x' })).rejects.toThrow(/does not fit/);
    expect(h.targetChats.proposalRows.size).toBe(0);
  });

  // Intended change (02, A4): the base echoes the words (with the client's `localId` as their
  // `clientId`, and their sender), then says it received them; the first message re-opens.
  it('serves the transcript with the person’s words', async () => {
    await assignHosted();
    const chat = await open();
    const told = await request(h.app)
      .post(`/api/target-chats/${chat.id}/messages`)
      .set(ADA)
      .send({ text: 'The login page fails on Safari.', state: STATE, localId: 'l-1' });
    expect(told.status, JSON.stringify(told.body)).toBe(202);
    await settle();
    const res = await request(h.app).get(`/api/target-chats/${chat.id}/session/events`).set(ADA);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.ticketId).toBe(chat.sessionKey);
    expect(res.body.data.events).toEqual([
      expect.objectContaining({
        kind: 'owner.text',
        actor: 'owner',
        text: 'The login page fails on Safari.',
        clientId: 'l-1',
        by: 'ada@example.com',
        seq: 1,
      }),
      expect.objectContaining({ kind: 'session.status', status: 'received', seq: 2 }),
      expect.objectContaining({ kind: 'session.status', status: 'reopening', seq: 3 }),
    ]);
    const bad = await request(h.app)
      .get(`/api/target-chats/${chat.id}/session/events?since=soon`)
      .set(ADA);
    expect(bad.status).toBe(400);
  });

  it('closes on its opener’s DELETE: the session ends, the next message is 409 CLOSED', async () => {
    const chat = await opened();
    const res = await request(h.app).delete(`/api/target-chats/${chat.id}`).set(ADA);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({ closed: true });
    expect(h.intake.sessions.closed).toContain(chat.sessionKey);
    expect(h.intake.sessions.isOpen(chat.sessionKey)).toBe(false);
    expect(h.targetChats.conversations.get(chat.id)).toMatchObject({
      state: 'closed',
      sessionOpen: false,
    });
    expect(h.targetChatFolders.folders.has(chat.id)).toBe(false);

    const again = await request(h.app).delete(`/api/target-chats/${chat.id}`).set(ADA);
    expect(again.body.data).toEqual({ closed: false });
    const told = await tell(chat.id, 'Still there?');
    expect(told.status).toBe(409);
    expect(told.body.error.code).toBe('CLOSED');
    const read = await request(h.app).get(`/api/target-chats/${chat.id}`).set(ADA);
    expect(read.body.data.state).toBe('closed');
  });

  // Intended baseline change 7 (_plans/mvp-rework/01-session-resume.md, step 6; pinned the other
  // way in step 1): another driver holding the session is a 409 that keeps the conversation's
  // folder; any other failed open still removes it.
  // Intended change (02, A4): the open runs after the 202, so a failed one is the session's
  // `error` in the transcript, not the call's status; the message waits for the next open.
  async function statuses(id: string): Promise<{ status: string; reason?: string }[]> {
    const res = await request(h.app).get(`/api/target-chats/${id}/session/events`).set(ADA);
    return (res.body.data.events as { kind: string; status?: string; reason?: string }[])
      .filter((e) => e.kind === 'session.status')
      .map((e) => ({
        status: e.status ?? '',
        ...(e.reason !== undefined && { reason: e.reason }),
      }));
  }

  it('another driver holds the session: busy elsewhere, and the folder is kept', async () => {
    await assignHosted();
    const chat = await open();
    const failing = vi
      .spyOn(h.intake.sessions, 'open')
      .mockRejectedValueOnce(new SessionBusyError(chat.sessionKey));

    const told = await tell(chat.id, 'The login page fails on Safari.');
    expect(told.status, JSON.stringify(told.body)).toBe(202);
    await settle();
    expect(failing).toHaveBeenCalledTimes(1);
    expect((await statuses(chat.id)).at(-1)).toEqual({
      status: 'error',
      reason: 'busy elsewhere, try again',
    });
    expect(h.targetChatFolders.folders.has(chat.id)).toBe(true);
    expect(h.targetChats.conversations.get(chat.id)?.sessionOpen).toBe(false);
  });

  it('any other failed open removes the folder and says why in the transcript', async () => {
    await assignHosted();
    const chat = await open();
    vi.spyOn(h.intake.sessions, 'open').mockRejectedValueOnce(new Error('spawn failed'));

    const told = await tell(chat.id, 'The login page fails on Safari.');
    expect(told.status, JSON.stringify(told.body)).toBe(202);
    await settle();
    expect((await statuses(chat.id)).at(-1)).toEqual({ status: 'error', reason: 'spawn failed' });
    expect(h.targetChatFolders.folders.has(chat.id)).toBe(false);
  });

  it('links a message’s files to the conversation and copies them into its folder; the close unlinks them', async () => {
    await assignHosted();
    const chat = await open();
    const file = await h.attachments.create(
      {
        id: randomUUID(),
        customerId,
        filename: 'safari error.png',
        contentType: 'image/png',
        bytes: 4,
        sha256: 'a'.repeat(64),
        createdBy: 'ada@example.com',
      },
      Buffer.from('shot'),
    );
    const told = await request(h.app)
      .post(`/api/target-chats/${chat.id}/messages`)
      .set(ADA)
      .send({ text: 'See the screenshot.', state: STATE, attachmentIds: [file.id] });
    expect(told.status, JSON.stringify(told.body)).toBe(202);
    const owner = { kind: 'target_chat' as const, id: chat.id };
    expect((await getAttachments().ofOwner(owner)).map((f) => f.id)).toEqual([file.id]);
    const name = `${file.id.slice(0, 8)}-safari-error.png`;
    expect(h.targetChatFolders.folders.get(chat.id)?.get(name)).toEqual(Buffer.from('shot'));
    expect(h.intake.sessions.lastOpen(chat.sessionKey).params.initialPrompt).toContain(
      'safari error.png',
    );
    const events = await request(h.app).get(`/api/target-chats/${chat.id}/session/events`).set(ADA);
    expect(events.body.data.events[0]).toMatchObject({
      kind: 'owner.text',
      attachmentIds: [file.id],
    });

    await request(h.app).delete(`/api/target-chats/${chat.id}`).set(ADA);
    expect(await getAttachments().ofOwner(owner)).toEqual([]);
  });

  it('refuses a System on every route', async () => {
    const chat = await opened();
    const proposalId = await propose(chat.sessionKey, { title: 'T' });
    await h.systems.add({
      name: 'Chat bot',
      auth0ClientId: 'chat-bot-client',
      customerId,
      createdBy: 'ops',
    });
    const base = `/api/target-chats/${chat.id}`;
    for (const res of [
      await request(h.app).post('/api/target-chats').set(SYSTEM).send(openBody()),
      await request(h.app).get(base).set(SYSTEM),
      await request(h.app).post(`${base}/messages`).set(SYSTEM).send({ text: 'x', state: STATE }),
      await request(h.app).get(`${base}/session/events`).set(SYSTEM),
      await request(h.app)
        .post(`${base}/proposals/${proposalId}/decisions`)
        .set(SYSTEM)
        .send({ field: 'title', outcome: 'accepted' }),
      await request(h.app).delete(base).set(SYSTEM),
    ]) {
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(res.body.error.code).toBe('SYSTEM_NOT_ALLOWED');
    }
    expect(h.targetChats.conversations.size).toBe(1);
    expect(h.targetChats.decisions).toEqual([]);
    expect(h.targetChats.conversations.get(chat.id)?.state).toBe('open');
  });

  it('lets the opener alone join its session room, while it is open', async () => {
    const chat = await opened();
    const rule = findSessionJoinRule('target-chat');
    if (rule === undefined) throw new Error('target chat registered no join rule');
    expect(
      await rule({ id: chat.id, principal: { sub: 'ada@example.com' }, moment: 'join' }),
    ).toEqual({
      ok: true,
    });
    expect(
      await rule({ id: chat.id, principal: { sub: 'bob@example.com' }, moment: 'join' }),
    ).toMatchObject({
      ok: false,
    });
    expect(
      await rule({ id: randomUUID(), principal: { sub: 'ada@example.com' }, moment: 'join' }),
    ).toMatchObject({
      ok: false,
    });
    await request(h.app).delete(`/api/target-chats/${chat.id}`).set(ADA);
    expect(
      await rule({ id: chat.id, principal: { sub: 'ada@example.com' }, moment: 'join' }),
    ).toMatchObject({
      ok: false,
    });
  });

  it('still delivers a closed chat’s last events to its opener, and to nobody else', async () => {
    const chat = await opened();
    const rule = findSessionJoinRule('target-chat');
    if (rule === undefined) throw new Error('target chat registered no join rule');
    await request(h.app).delete(`/api/target-chats/${chat.id}`).set(ADA);
    expect(
      await rule({ id: chat.id, principal: { sub: 'ada@example.com' }, moment: 'delivery' }),
    ).toEqual({ ok: true });
    expect(
      await rule({ id: chat.id, principal: { sub: 'bob@example.com' }, moment: 'delivery' }),
    ).toMatchObject({ ok: false });
    expect(
      await rule({ id: randomUUID(), principal: { sub: 'ada@example.com' }, moment: 'delivery' }),
    ).toMatchObject({ ok: false });
  });

  it('answers 400 on a malformed body or id, and refuses what the target does not take', async () => {
    await assignHosted();
    const noType = await request(h.app).post('/api/target-chats').set(ADA).send({ ref: {} });
    expect(noType.status).toBe(400);
    const unknownType = await request(h.app)
      .post('/api/target-chats')
      .set(ADA)
      .send(openBody({ type: 'spaceship' }));
    expect(unknownType.status).toBe(400);
    expect(unknownType.body.error.code).toBe('UNKNOWN_TARGET');
    const badRef = await request(h.app)
      .post('/api/target-chats')
      .set(ADA)
      .send(openBody({ ref: { customerId: 'nope', formId: 'f' } }));
    expect(badRef.status).toBe(422);
    expect(badRef.body.error.code).toBe('INVALID_TARGET');
    const badDescriptor = await request(h.app)
      .post('/api/target-chats')
      .set(ADA)
      .send(openBody({ descriptor: { version: 1, purpose: 'x', fields: [] } }));
    expect(badDescriptor.status).toBe(422);
    expect(badDescriptor.body.error.code).toBe('INVALID_TARGET');
    const otherActivity = await request(h.app)
      .post('/api/target-chats')
      .set(ADA)
      .send(openBody({ activity: 'developer' }));
    expect(otherActivity.status).toBe(422);
    expect(otherActivity.body.error.code).toBe('ACTIVITY_NOT_ALLOWED');
    expect(h.targetChats.conversations.size).toBe(0);

    const chat = await open();
    const empty = await request(h.app)
      .post(`/api/target-chats/${chat.id}/messages`)
      .set(ADA)
      .send({ text: '', state: STATE });
    expect(empty.status).toBe(400);
    const outcome = await decide(chat.id, randomUUID(), { field: 'title', outcome: 'maybe' });
    expect(outcome.status).toBe(400);
    const badProposalId = await decide(chat.id, 'p-1', { field: 'title', outcome: 'accepted' });
    expect(badProposalId.status).toBe(400);
    const badId = await request(h.app).get('/api/target-chats/not-a-uuid').set(ADA);
    expect(badId.status).toBe(400);
    const missing = await request(h.app).get(`/api/target-chats/${randomUUID()}`).set(ADA);
    expect(missing.status).toBe(404);
    expect(h.intake.sessions.opened).toEqual([]);
  });

  it('opens a work item conversation with its form and its read tools beside `propose`', async () => {
    const chat = await opened({
      type: 'work_item',
      ref: { customerId, formId: 'pane:new-bug' },
      state: { ...STATE, kind: 'bug', clientId: TEST_IDS.clientId, projectIds: [] },
      descriptor: {
        ...DESCRIPTOR,
        fields: [
          ...DESCRIPTOR.fields,
          { key: 'kind', label: 'Kind', kind: 'text' },
          { key: 'description', label: 'Description', kind: 'markdown' },
          { key: 'mockup', label: 'Mockup', kind: 'mockup' },
        ],
      },
    });
    expect(chat).toMatchObject({ type: 'work_item', activityType: 'target_chat' });
    const session = h.intake.sessions.lastOpen(chat.sessionKey);
    expect(session.params.systemPromptAppend).toContain(MOCKUP_GUIDE);
    expect(session.params.systemPromptAppend).not.toContain(WIREFRAME_GUIDE);
    expect(session.params.sessionTools?.tools.map((t) => t.name)).toEqual([
      'propose',
      'mockup_check',
      'similar_work',
      'work_items_search',
      'functional_areas',
    ]);
    expect(session.params.allowedTools).toEqual(
      expect.arrayContaining([
        toolWireName('target', 'similar_work'),
        toolWireName('target', 'work_items_search'),
        toolWireName('target', 'functional_areas'),
      ]),
    );
    expect(session.params.systemPromptAppend).toContain('a work item draft (pane:new-bug)');
    // Its tools read for the conversation's customer and the latest state.
    expect(await h.intake.sessions.call(chat.sessionKey, 'functional_areas', {})).toMatchObject({
      areas: [],
    });
    expect(
      await h.intake.sessions.call(chat.sessionKey, 'work_items_search', { q: 'Safari' }),
    ).toEqual({ workItems: [] });
  });

  // merge-conflict-with-main 2.5: the assistant beside the conflict pane — the form target over
  // the conflicts' resolutions, with the merge conflict's read tools, on target chat's own
  // assignment.
  it('opens a merge conflict conversation with its read tools beside `propose`', async () => {
    const { id } = await storedMergeConflict(h);
    const chat = await opened({
      type: 'merge_conflict',
      ref: { customerId, formId: id },
      state: { c1: null, c2: null },
      descriptor: {
        version: 1,
        purpose: 'Resolve each conflict of a merge conflict with the target branch.',
        fields: [
          { key: 'c1', label: 'src/picker.ts, from line 1', kind: 'text' },
          { key: 'c2', label: 'logo.png', kind: 'text' },
        ],
      },
    });
    expect(chat).toMatchObject({ type: 'merge_conflict', activityType: 'target_chat' });
    const session = h.intake.sessions.lastOpen(chat.sessionKey);
    expect(session.params.sessionTools?.tools.map((t) => t.name)).toEqual([
      'propose',
      'conflict',
      'file',
      'commit_diff',
      'cr_documents',
    ]);
    expect(session.params.systemPromptAppend).toContain(
      `the resolutions of a merge conflict (${id})`,
    );
    expect(await h.intake.sessions.call(chat.sessionKey, 'conflict', { id: 'c1' })).toMatchObject({
      path: 'src/picker.ts',
      left: 'export const picker = 2;\n',
      right: 'export const picker = 3;\n',
    });
  });
});
