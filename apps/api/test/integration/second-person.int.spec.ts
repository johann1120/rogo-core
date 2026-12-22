// Today's rules for a second person (_plans/mvp-rework/12-authorize-by-permissions.md, A0): the
// baselines A2 moves behind `ConversationAccess`, pinned on the code as it is before the move, each
// as a person who did not open the conversation (`x-test-user`). Under `EveryoneGrants` every row
// of 12's purpose table reduces to these; they stay green through A and B, and change only at C1
// (target chat's join opens to the scope's viewers).
//
//   - intake: a second person joins its room and writes in it (any person, while open)
//   - the CR step: a second person joins the room of a pending `auto_session` ticket and writes;
//     a ticket that is not one is refused
//   - target chat: any person reads it; only its opener joins its room and writes (NOT_OPENER)
//
// The retro follow-up's are `run-conversations.spec.ts` ("a second person joins and asks"); a
// non-requester deciding a bot's request is `agent-approvals.int.spec.ts` ("any signed-in person").

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { createTicketJoinAuthorizer } from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionJoinAuthorizer.js';
import { registerSubjectResolvers } from '../../src/platform/core/ports/SubjectCustomers.port.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
// The seeded interactive agent: `auto_session` on Claude Code.
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const ADA_SUB = 'ada@example.com';
const BOB_SUB = 'bob@example.com';
const ADA = { 'x-test-user': ADA_SUB };
const BOB = { 'x-test-user': BOB_SUB };
const TICKET_ID = '00000000-0000-4000-8000-00000000ab01';
const STATE = { title: '', severity: null, labels: [] };
const DESCRIPTOR = {
  version: 1,
  purpose: 'File a bug against the product.',
  fields: [{ key: 'title', label: 'Title', kind: 'text', required: true, maxLength: 200 }],
};

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function seedTicket(h: TestHarness, over: Partial<InteractiveTicketRow> = {}): void {
  registerSubjectResolvers({
    ticketId: (id) =>
      Promise.resolve(id === TICKET_ID ? { customerId: TEST_IDS.customerId } : null),
  });
  h.store.interactiveTickets.set(TICKET_ID, {
    id: TICKET_ID,
    changeRequestId: '00000000-0000-4000-8000-00000000c001',
    phaseId: null,
    activityType: 'solution_architect',
    activityRecordId: 'rec-1',
    kind: 'auto_session',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 7,
    crSlug: 'demo',
    repositoryId: 'repo-1',
    worktreePath: '/data/wt/cr-1',
    branch: 'cr-demo',
    promptSeed: 'Design.',
    priorComments: [],
    stepKey: 'step-1/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
    ...over,
  });
}

describe('a second person, on today’s rules (12 A0)', () => {
  let h: TestHarness;
  const join = createTicketJoinAuthorizer();

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(async () => {
    await h.intake.launcher.settled();
    resetAllPorts();
  });

  it('intake: a second person joins its room and writes in it, while it is open', async () => {
    const item = await request(h.app)
      .post('/api/work-items')
      .set(ADA)
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'Show the VAT number on invoices',
        description: "Every invoice shows the customer's VAT number.",
        acceptanceCriteria: 'The invoice shows the VAT number',
        projectIds: [projectId],
      });
    expect(item.status, JSON.stringify(item.body)).toBe(201);
    const started = await request(h.app)
      .post('/api/dev/cr-intake/intakes')
      .set(ADA)
      .send({
        customerId,
        workItemId: (item.body.data as { id: string }).id,
        assignments: [{ activityType: 'cr_intake', agentId: HOSTED_AGENT }],
      });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const id = (started.body.data as { id: string }).id;
    const key = `cr-intake:${id}`;

    expect(await join({ ticketId: key, user: { sub: BOB_SUB }, moment: 'join' })).toEqual({
      ok: true,
    });
    const read = await request(h.app).get(`/api/conversations/${id}`).set(BOB);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const sent = await request(h.app)
      .post(`/api/conversations/${id}/messages`)
      .set(BOB)
      .send({ text: 'Put it under the address.' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    expect(sent.body.data).toEqual({ outcome: 'sent' });
    expect(h.intake.sessions.sent.at(-1)).toMatchObject({ key });

    const cancelled = await request(h.app)
      .post(`/api/cr-intake/intakes/${id}/cancel`)
      .set(ADA)
      .send({ customerId });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBeLessThan(300);
    expect(await join({ ticketId: key, user: { sub: BOB_SUB }, moment: 'join' })).toEqual({
      ok: false,
      reason: 'the intake is not open',
    });
  });

  it('the CR step: a second person joins a pending auto_session ticket’s room and writes', async () => {
    seedTicket(h);
    expect(await join({ ticketId: TICKET_ID, user: { sub: BOB_SUB }, moment: 'join' })).toEqual({
      ok: true,
    });
    const read = await request(h.app).get(`/api/conversations/${TICKET_ID}`).set(BOB);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.data).toMatchObject({ purpose: 'cr_step', state: 'open' });
    const sent = await request(h.app)
      .post(`/api/conversations/${TICKET_ID}/messages`)
      .set(BOB)
      .send({ text: 'Keep the old table.' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);

    seedTicket(h, { kind: 'user_session' });
    expect(await join({ ticketId: TICKET_ID, user: { sub: BOB_SUB }, moment: 'join' })).toEqual({
      ok: false,
      reason: 'ticket is not a pending hosted-session ticket',
    });
  });

  it('target chat: a second person reads it; only its opener joins the room and writes', async () => {
    const assigned = await request(h.app).put('/api/activity-assignments').set(ADA).send({
      activityType: 'target_chat',
      scopeLevel: 'customer',
      scopeId: customerId,
      agentId: HOSTED_AGENT,
    });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    const opened = await request(h.app)
      .post('/api/target-chats')
      .set(ADA)
      .send({
        type: 'form',
        ref: { customerId, formId: 'new-bug' },
        state: STATE,
        descriptor: DESCRIPTOR,
      });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const chat = opened.body.data as { id: string; sessionKey: string };
    await settle();

    expect(
      await join({ ticketId: chat.sessionKey, user: { sub: ADA_SUB }, moment: 'join' }),
    ).toEqual({ ok: true });
    expect(
      await join({ ticketId: chat.sessionKey, user: { sub: BOB_SUB }, moment: 'join' }),
    ).toEqual({
      ok: false,
      reason: 'the conversation is not yours, or it is closed',
    });
    const read = await request(h.app).get(`/api/conversations/${chat.id}`).set(BOB);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const sent = await request(h.app)
      .post(`/api/conversations/${chat.id}/messages`)
      .set(BOB)
      .send({ text: 'Mine now.', context: { state: STATE } });
    expect(sent.status).toBe(403);
    expect(sent.body.error.code).toBe('NOT_OPENER');
    const closed = await request(h.app).post(`/api/conversations/${chat.id}/close`).set(BOB);
    expect(closed.status).toBe(403);
    expect(closed.body.error.code).toBe('NOT_OPENER');
  });
});
