// Phase 3 — the interactive-session HTTP surface (start / submit / cancel). Maps
// the orchestrator's outcomes + typed errors to the status codes the resolve
// route established. Drives the FakeAgentSessionService on the harness; no SDK,
// no Temporal, no Docker.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stampSessionEvent } from '../../src/agent-execution/core/agent-sessions/session-event-envelope.js';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import type { OpenHostedSessionInput } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import type { AgentSessionBridge } from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import {
  registerAgentSessionBridge,
  resetAgentSessionBridge,
  roomForTicket,
} from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import {
  NoSessionForTicketError,
  RejectedRequiresCommentsError,
  SessionAlreadyOpenError,
  SessionCapReachedError,
  TicketNotHostedError,
  TicketNotInteractiveError,
  WorkflowSignalFailedError,
} from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionService.js';
import { registerSubjectResolvers } from '../../src/platform/core/ports/SubjectCustomers.port.js';

import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'operator' };
const CR_ID = '00000000-0000-4000-8000-00000000c001';
const TICKET_ID = '00000000-0000-4000-8000-00000000aa01';

function seedTicket(harness: TestHarness, over: Partial<InteractiveTicketRow> = {}): string {
  registerSubjectResolvers({
    ticketId: (id) =>
      Promise.resolve(id === TICKET_ID ? { customerId: TEST_IDS.customerId } : null),
  });
  const row: InteractiveTicketRow = {
    id: TICKET_ID,
    changeRequestId: CR_ID,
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
  };
  harness.store.interactiveTickets.set(row.id, row);
  return row.id;
}

const base = `/api/change-requests/${CR_ID}/tickets/${TICKET_ID}`;

// A spy bridge: records the ticketIds attach() was called with. The route calls
// getAgentSessionBridge()?.attach(ticketId) on a successful start — this is the
// seam between the HTTP layer and the relay, otherwise unexercised because the
// default harness wires no bridge.
function spyBridge(): { attached: string[] } {
  const attached: string[] = [];
  registerAgentSessionBridge({
    attach: (ticketId: string) => attached.push(ticketId),
  } as unknown as AgentSessionBridge);
  return { attached };
}

describe('interactive session routes (Phase 3)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(async () => {
    await closeEditors();
    resetAllPorts();
    resetAgentSessionBridge();
  });

  // ── the CR step's conversation (03 3.1) ──────────────────────────────────

  // A rig run starts its step with `bypassPermissions` and its own instructions; a message after a
  // park re-opens it through the base, started the same way, with the message as its first prompt.
  it('start options reach the session on start, and on a re-open after a park', async () => {
    seedTicket(harness);
    const started = await request(harness.app)
      .post(`${base}/session`)
      .set(auth)
      .send({ permissionMode: 'bypassPermissions', extraInstructions: 'Keep it short.' });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const options = { permissionMode: 'bypassPermissions', extraInstructions: 'Keep it short.' };
    expect(harness.agentSessions.startCalls).toEqual([{ ticketId: TICKET_ID, options }]);
    expect(harness.store.interactiveTickets.get(TICKET_ID)?.startOptions).toEqual(options);

    // No session holds the key here: it is parked, and the message re-opens it.
    const sent = await request(harness.app)
      .post(`/api/conversations/${TICKET_ID}/messages`)
      .set(auth)
      .send({ text: 'Carry on with the rollback.', localId: 'l-1' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    expect(sent.body.data).toEqual({ outcome: 'reopening' });
    await vi.waitFor(() => {
      expect(harness.agentSessions.startCalls).toHaveLength(2);
    });
    expect(harness.agentSessions.startCalls[1]).toEqual({
      ticketId: TICKET_ID,
      options: { ...options, firstMessage: 'Carry on with the rollback.' },
    });
  });

  // End = submit only. Cancel parks: the ticket stays pending, so the conversation stays open, and
  // the next message opens a session again (fresh — the real service forgets the anchor on cancel,
  // agent-session-service.int.spec.ts).
  it('cancel leaves the ticket pending and the conversation open; the next message opens it again', async () => {
    seedTicket(harness);
    expect((await request(harness.app).post(`${base}/session`).set(auth)).status).toBe(201);
    const cancelled = await request(harness.app).post(`${base}/session/cancel`).set(auth);
    expect(cancelled.status).toBe(200);
    expect(harness.agentSessions.cancelled).toEqual([TICKET_ID]);
    expect(harness.store.interactiveTickets.get(TICKET_ID)?.status).toBe('pending');

    const view = await request(harness.app).get(`/api/conversations/${TICKET_ID}`).set(auth);
    expect(view.status, JSON.stringify(view.body)).toBe(200);
    expect(view.body.data).toMatchObject({ id: TICKET_ID, purpose: 'cr_step', state: 'open' });

    const sent = await request(harness.app)
      .post(`/api/conversations/${TICKET_ID}/messages`)
      .set(auth)
      .send({ text: 'Start over.' });
    expect(sent.body.data).toEqual({ outcome: 'reopening' });
    await vi.waitFor(() => {
      expect(harness.agentSessions.startCalls).toHaveLength(2);
    });
    expect(harness.agentSessions.startCalls[1]?.options).toEqual({ firstMessage: 'Start over.' });
  });

  it('submit ends the conversation: the ticket resolved, the conversation closed, a message refused', async () => {
    seedTicket(harness);
    expect((await request(harness.app).post(`${base}/session`).set(auth)).status).toBe(201);
    const submitted = await request(harness.app)
      .post(`${base}/session/submit`)
      .set(auth)
      .send({ outcome: 'completed' });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
    // The fake service resolves nothing; the real one resolves the ticket, as here.
    const row = harness.store.interactiveTickets.get(TICKET_ID);
    if (row === undefined) throw new Error('no ticket');
    harness.store.interactiveTickets.set(TICKET_ID, { ...row, status: 'resolved' });

    const view = await request(harness.app).get(`/api/conversations/${TICKET_ID}`).set(auth);
    expect(view.body.data).toMatchObject({ state: 'closed' });
    const sent = await request(harness.app)
      .post(`/api/conversations/${TICKET_ID}/messages`)
      .set(auth)
      .send({ text: 'One more thing.' });
    expect(sent.status).toBe(409);
    expect(sent.body.error.code).toBe('CLOSED');
  });

  // ── start ────────────────────────────────────────────────────────────────

  it('POST .../session starts a session and returns the id + room', async () => {
    seedTicket(harness);
    const res = await request(harness.app).post(`${base}/session`).set(auth);
    expect(res.status).toBe(201);
    expect(res.body.data.sessionId).toBe('fake_session_1');
    expect(res.body.data.ticketId).toBe(TICKET_ID);
    expect(res.body.data.room).toBe(roomForTicket(TICKET_ID));
    expect(harness.agentSessions.started).toEqual([TICKET_ID]);
  });

  it('POST .../session is 404 when the ticket is not on the named CR', async () => {
    seedTicket(harness, { changeRequestId: '00000000-0000-4000-8000-00000000c999' });
    const res = await request(harness.app).post(`${base}/session`).set(auth);
    expect(res.status).toBe(404);
    expect(harness.agentSessions.started).toHaveLength(0);
  });

  it('POST .../session is 409 when a session is already open', async () => {
    seedTicket(harness);
    harness.agentSessions.startError = new SessionAlreadyOpenError(TICKET_ID);
    const res = await request(harness.app).post(`${base}/session`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SESSION_ALREADY_OPEN');
  });

  it('POST .../session is 409 when the ticket is not a pending interactive ticket', async () => {
    seedTicket(harness);
    harness.agentSessions.startError = new TicketNotInteractiveError(TICKET_ID);
    const res = await request(harness.app).post(`${base}/session`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TICKET_NOT_PENDING');
  });

  // harness-session-modes D3 — a `user_session` ticket is the developer's own
  // editor; Rogo never hosts it, and the answer names the editor path rather
  // than a retry.
  it('POST .../session is 409 TICKET_NOT_HOSTED for a user-session ticket', async () => {
    seedTicket(harness);
    harness.agentSessions.startError = new TicketNotHostedError(TICKET_ID, 'solution_architect');
    const res = await request(harness.app).post(`${base}/session`).set(auth);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TICKET_NOT_HOSTED');
    expect(res.body.error.message).toContain('own editor');
  });

  it('POST .../session is 429 when the global concurrency cap is reached', async () => {
    seedTicket(harness);
    harness.agentSessions.startError = new SessionCapReachedError(10);
    const res = await request(harness.app).post(`${base}/session`).set(auth);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('SESSION_CAP_REACHED');
  });

  it('does NOT attach the relay when start fails (429 cap reached)', async () => {
    seedTicket(harness);
    const bridge = spyBridge();
    harness.agentSessions.startError = new SessionCapReachedError(10);
    const res = await request(harness.app).post(`${base}/session`).set(auth);
    expect(res.status).toBe(429);
    expect(bridge.attached).toEqual([]);
  });

  it('attaches the relay exactly once on a successful start', async () => {
    seedTicket(harness);
    const bridge = spyBridge();
    const res = await request(harness.app).post(`${base}/session`).set(auth);
    expect(res.status).toBe(201);
    expect(bridge.attached).toEqual([TICKET_ID]);
  });

  it('does NOT attach the relay when start fails (409 already-open)', async () => {
    seedTicket(harness);
    const bridge = spyBridge();
    harness.agentSessions.startError = new SessionAlreadyOpenError(TICKET_ID);
    const res = await request(harness.app).post(`${base}/session`).set(auth);
    expect(res.status).toBe(409);
    expect(bridge.attached).toEqual([]);
  });

  it('does NOT attach the relay when the ticket is not on the named CR (404)', async () => {
    seedTicket(harness, { changeRequestId: '00000000-0000-4000-8000-00000000c999' });
    const bridge = spyBridge();
    const res = await request(harness.app).post(`${base}/session`).set(auth);
    expect(res.status).toBe(404);
    expect(bridge.attached).toEqual([]);
  });

  // ── submit ───────────────────────────────────────────────────────────────

  it('POST .../session/submit forwards the verdict + resolver user id', async () => {
    seedTicket(harness);
    const res = await request(harness.app)
      .post(`${base}/session/submit`)
      .set(auth)
      .send({ outcome: 'completed', comments: 'shipped' });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ ticketId: TICKET_ID, outcome: 'completed' });
    expect(harness.agentSessions.submitted).toEqual([
      {
        ticketId: TICKET_ID,
        verdict: { outcome: 'completed', comments: 'shipped', resolvedByUserId: 'operator' },
      },
    ]);
  });

  it('a session starts, reads and submits a ticket for the person', async () => {
    seedTicket(harness);
    registerSubjectResolvers({
      changeRequestId: (id) =>
        Promise.resolve(id === CR_ID ? { customerId: TEST_IDS.customerId } : null),
    });
    const editor = await editorOf(harness);
    const ticket = { changeRequestId: CR_ID, ticketId: TICKET_ID };
    await editor.ok('ticket_session_start', ticket);
    expect(harness.agentSessions.startCalls).toMatchObject([{ ticketId: TICKET_ID }]);
    expect(await editor.ok('ticket_session_read', ticket)).toMatchObject({
      session: { ticketId: TICKET_ID },
      events: [],
    });
    await editor.ok('ticket_session_submit', { ...ticket, outcome: 'completed', comments: 'ok' });
    expect(harness.agentSessions.submitted).toMatchObject([
      { ticketId: TICKET_ID, verdict: { outcome: 'completed', comments: 'ok' } },
    ]);
    await editor.refused('ticket_session_submit', { ...ticket, outcome: 'banana' });
    await editor.refused('ticket_workspace_open', {
      ...ticket,
      ticketId: '00000000-0000-4000-8000-00000000aa99',
    });
  });

  it('POST .../session/submit is 400 when the orchestrator rejects without comments', async () => {
    seedTicket(harness);
    harness.agentSessions.submitError = new RejectedRequiresCommentsError(TICKET_ID);
    const res = await request(harness.app)
      .post(`${base}/session/submit`)
      .set(auth)
      .send({ outcome: 'rejected' });
    expect(res.status).toBe(400);
  });

  it('POST .../session/submit is 409 when the ticket is no longer pending', async () => {
    seedTicket(harness);
    harness.agentSessions.submitError = new TicketNotInteractiveError(TICKET_ID);
    const res = await request(harness.app)
      .post(`${base}/session/submit`)
      .set(auth)
      .send({ outcome: 'completed' });
    expect(res.status).toBe(409);
  });

  it('POST .../session/submit is 502 when the workflow signal fails', async () => {
    seedTicket(harness);
    harness.agentSessions.submitError = new WorkflowSignalFailedError(
      TICKET_ID,
      new Error('temporal down'),
    );
    const res = await request(harness.app)
      .post(`${base}/session/submit`)
      .set(auth)
      .send({ outcome: 'completed' });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('WORKFLOW_SIGNAL_FAILED');
  });

  it('POST .../session/submit is 400 on an invalid outcome (zod)', async () => {
    seedTicket(harness);
    const res = await request(harness.app)
      .post(`${base}/session/submit`)
      .set(auth)
      .send({ outcome: 'banana' });
    expect(res.status).toBe(400);
    expect(harness.agentSessions.submitted).toHaveLength(0);
  });

  // ── cancel ───────────────────────────────────────────────────────────────

  it('POST .../session/cancel closes the session without resolving', async () => {
    seedTicket(harness);
    const res = await request(harness.app).post(`${base}/session/cancel`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ ticketId: TICKET_ID, cancelled: true });
    expect(harness.agentSessions.cancelled).toEqual([TICKET_ID]);
    expect(harness.agentSessions.submitted).toHaveLength(0);
  });

  it('POST .../session/cancel is 404 when the ticket is not on the named CR', async () => {
    seedTicket(harness, { changeRequestId: '00000000-0000-4000-8000-00000000c999' });
    const res = await request(harness.app).post(`${base}/session/cancel`).set(auth);
    expect(res.status).toBe(404);
  });

  it('POST .../session/cancel is 404 when there is no open session for the ticket', async () => {
    seedTicket(harness);
    harness.agentSessions.cancelError = new NoSessionForTicketError(TICKET_ID);
    const res = await request(harness.app).post(`${base}/session/cancel`).set(auth);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NO_SESSION');
  });
});

// ── a CR step session's held message (formerly the web e2e interactive-session.spec.ts) ──────
//
// The hosted step asks a question; a message the person types while it is open is echoed held;
// the session parks; the answers — or a skip — re-open the step (`cr_step`'s `startForTicket`),
// its first message the answers and the held message, which reaches it once and is not flushed
// again afterwards. The intake purpose's twin is intake-conversation.int.spec.ts.
const transcript = () => getAgentSessionLog().readLatest(TICKET_ID, 200);

describe('a CR step session: a held message reaches the re-opened step once', () => {
  let harness: TestHarness;
  const REF = 'batch-1';
  const HELD = 'Also check the rollback, please.';

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    resetAgentSessionBridge();
  });

  const message = (text: string) =>
    request(harness.app)
      .post(`/api/conversations/${TICKET_ID}/messages`)
      .set(auth)
      .send({ text, localId: `l-${text.length}` });
  const answers = (body: Record<string, unknown>) =>
    request(harness.app).post(`/api/conversations/${TICKET_ID}/answers`).set(auth).send(body);
  // Every text the step was given: its re-opens' first messages and what was sent to it live.
  const toldTheStep = () => [
    ...harness.agentSessions.startCalls.map((call) => call.options?.firstMessage ?? ''),
    ...harness.intake.sessions.sent.filter((m) => m.key === TICKET_ID).map((m) => m.text),
  ];

  // The step's session, live on the host, asking one question.
  async function asking(): Promise<void> {
    seedTicket(harness);
    const started = await request(harness.app).post(`${base}/session`).set(auth);
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    await harness.intake.sessions.open({
      key: TICKET_ID,
      params: {},
    } as unknown as OpenHostedSessionInput);
    await getAgentSessionLog().append(
      TICKET_ID,
      stampSessionEvent(
        {
          kind: 'agent.questions',
          actor: 'agent',
          refId: REF,
          questions: [
            {
              id: 'q1',
              question: 'What should I check first?',
              options: [
                { id: 'tests', label: 'The tests' },
                { id: 'docs', label: 'The docs' },
              ],
            },
          ],
          status: 'asked',
        },
        't1',
      ),
    );
  }

  // Typed while the question is open: echoed at once, held for the answers; then the session parks.
  async function heldThenParked(): Promise<void> {
    const typed = await message(HELD);
    expect(typed.status, JSON.stringify(typed.body)).toBe(202);
    expect(typed.body.data).toEqual({ outcome: 'held' });
    const echoed = (await transcript()).filter((e) => e.kind === 'owner.text' && e.text === HELD);
    expect(echoed).toHaveLength(1);
    expect(echoed[0]).toMatchObject({ held: { reason: 'questions', batchRefId: REF } });
    expect(toldTheStep().filter((text) => text.includes(HELD))).toEqual([]);
    await harness.intake.sessions.park(TICKET_ID, 'idle');
    expect(harness.intake.sessions.isOpen(TICKET_ID)).toBe(false);
  }

  it('park → answer: the answers re-open the step, and the held message reaches it once', async () => {
    await asking();
    await heldThenParked();

    const res = await answers({
      batchRefId: REF,
      answers: [{ questionId: 'q1', optionId: 'tests' }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data).toEqual({ outcome: 'reopening' });
    await vi.waitFor(() => {
      expect(harness.agentSessions.startCalls).toHaveLength(2);
    });
    const first = harness.agentSessions.startCalls[1]?.options?.firstMessage ?? '';
    expect(first).toContain('What should I check first? The tests');
    expect(first).toContain(HELD);
    expect(harness.agentSessions.startCalls[1]?.ticketId).toBe(TICKET_ID);

    // The batch is closed: a message now opens a turn of its own, and the held one is not sent again.
    const after = await message('Thanks.');
    expect(after.status, JSON.stringify(after.body)).toBe(202);
    expect(after.body.data).not.toEqual({ outcome: 'held' });
    await vi.waitFor(() => {
      expect(toldTheStep().some((text) => text.includes('Thanks.'))).toBe(true);
    });
    expect(toldTheStep().filter((text) => text.includes(HELD))).toHaveLength(1);
  });

  it('park → skip: the skip re-opens the step, and the held message reaches it once', async () => {
    await asking();
    await heldThenParked();

    const res = await answers({ batchRefId: REF, answers: [], skipReason: 'Use your judgement' });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data).toEqual({ outcome: 'reopening' });
    await vi.waitFor(() => {
      expect(harness.agentSessions.startCalls).toHaveLength(2);
    });
    const first = harness.agentSessions.startCalls[1]?.options?.firstMessage ?? '';
    expect(first).toContain('What should I check first? Skipped: Use your judgement');
    expect(first).toContain(HELD);
    expect((await transcript()).find((e) => e.kind === 'owner.answer')).toMatchObject({
      questionBatchId: REF,
      partial: false,
      answers: [{ questionId: 'q1', text: 'Skipped: Use your judgement' }],
    });

    const after = await message('Thanks.');
    expect(after.body.data).not.toEqual({ outcome: 'held' });
    await vi.waitFor(() => {
      expect(toldTheStep().some((text) => text.includes('Thanks.'))).toBe(true);
    });
    expect(toldTheStep().filter((text) => text.includes(HELD))).toHaveLength(1);
  });
});
