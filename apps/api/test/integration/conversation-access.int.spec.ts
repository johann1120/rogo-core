// `GET /api/conversations/:id/access` (_plans/mvp-rework/12-authorize-by-permissions.md, A4): what
// the asking person (`x-test-user`) may do in a conversation, as booleans the web reads — the
// composer read-only when `write` is false. Under today's `EveryoneGrants`: target chat's opener
// writes, anyone else reads; an intake and a CR step are anyone's. Under `FakeGrants`: a Viewer
// reads and does not write, a person with no grant on the customer reads nothing (404), a missing
// conversation is 404, and an unreadable grants store is 503.
//
// The mixed-sender turns are `callers.spec.ts`; the socket's `permission` / `interrupt` from a
// reader, and after a revocation, are `agent-session-bridge.spec.ts`.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants } from '../../src/organization/core/ports/Grants.port.js';
import { registerSubjectResolvers } from '../../src/platform/core/ports/SubjectCustomers.port.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const { customerId } = TEST_IDS;
const HOSTED_AGENT = '00000000-0000-4000-8000-000000000030';
const ADA = { 'x-test-user': 'ada@example.com' };
const BOB = { 'x-test-user': 'bob@example.com' };
const TICKET_ID = '00000000-0000-4000-8000-00000000ac01';
const STATE = { title: '', severity: null, labels: [] };
const DESCRIPTOR = {
  version: 1,
  purpose: 'File a bug against the product.',
  fields: [{ key: 'title', label: 'Title', kind: 'text', required: true, maxLength: 200 }],
};

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function seedTicket(h: TestHarness): void {
  registerSubjectResolvers({
    ticketId: (id) =>
      Promise.resolve(id === TICKET_ID ? { customerId: TEST_IDS.customerId } : null),
  });
  const row: InteractiveTicketRow = {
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
  };
  h.store.interactiveTickets.set(row.id, row);
}

describe('GET /api/conversations/:id/access (12 A4)', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(() => {
    resetAllPorts();
  });

  async function targetChat(): Promise<string> {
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
    await settle();
    return (opened.body.data as { id: string }).id;
  }

  const access = (id: string, who: Record<string, string>) =>
    request(h.app).get(`/api/conversations/${id}/access`).set(who);

  it('target chat today: its opener writes, a second person reads only', async () => {
    const id = await targetChat();
    const ada = await access(id, ADA);
    expect(ada.status, JSON.stringify(ada.body)).toBe(200);
    // Intended change (12 B5): the asker's own id rides along, so a card says "you"; `tools`
    // says which act cards the asker may decide.
    expect(ada.body.data).toEqual({
      read: true,
      write: true,
      stepIn: true,
      tools: expect.objectContaining({ 'rogo-work.edit_work_item': true }),
      you: 'ada@example.com',
    });
    const bob = await access(id, BOB);
    expect(bob.body.data).toMatchObject({ read: true, write: false });
  });

  it('a CR step today: any person reads and writes', async () => {
    seedTicket(h);
    const bob = await access(TICKET_ID, BOB);
    expect(bob.status, JSON.stringify(bob.body)).toBe(200);
    expect(bob.body.data).toMatchObject({ read: true, write: true });
  });

  it('a closed conversation reads, and writes no more', async () => {
    const id = await targetChat();
    expect((await request(h.app).post(`/api/conversations/${id}/close`).set(ADA)).status).toBe(200);
    const ada = await access(id, ADA);
    expect(ada.body.data).toMatchObject({ read: true, write: false });
  });

  it('by permission: a Viewer reads only; unrelated and missing conversations are hidden', async () => {
    seedTicket(h);
    const grants = new FakeGrants()
      .grant('ada@example.com', 'viewer', '*')
      .grant('bob@example.com', 'engineer', '*');
    registerGrants(grants);
    const viewer = await access(TICKET_ID, ADA);
    expect(viewer.body.data).toEqual({
      read: true,
      write: false,
      stepIn: false,
      tools: expect.objectContaining({ 'rogo-cr.cancel_cr': false }),
      you: 'ada@example.com',
    });
    const engineer = await access(TICKET_ID, BOB);
    expect(engineer.body.data).toEqual({
      read: true,
      write: true,
      stepIn: true,
      tools: expect.objectContaining({ 'rogo-cr.cancel_cr': true }),
      you: 'bob@example.com',
    });
    // A Viewer's message is refused with the permission's words, nothing else.
    const sent = await request(h.app)
      .post(`/api/conversations/${TICKET_ID}/messages`)
      .set(ADA)
      .send({ text: 'Let me in.' });
    expect(sent.status).toBe(403);
    expect(sent.body.error).toMatchObject({
      code: 'FORBIDDEN',
      message: 'You don’t have permission to do that here.',
    });

    const stranger = await access(TICKET_ID, { 'x-test-user': 'cy@example.com' });
    expect(stranger.status).toBe(404);
    expect(stranger.body.error.code).toBe('NOT_FOUND');
    const missing = await access('00000000-0000-4000-8000-00000000ffff', BOB);
    expect(missing.status).toBe(404);
  });

  it('fails closed: an unreadable grants store is 503', async () => {
    seedTicket(h);
    const grants = new FakeGrants();
    grants.failWith();
    registerGrants(grants);
    const res = await access(TICKET_ID, BOB);
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'UNAVAILABLE', retriable: true });
  });

  it('refuses a System', async () => {
    seedTicket(h);
    const res = await access(TICKET_ID, { 'x-test-user': 'chat-bot-client@clients' });
    expect(res.status).toBe(403);
  });
});
