// C5 — observability chaos drills. Deliberately break things and assert the
// failure is LEGIBLE — a structured, correlated error and a server-visible trail
// — not a blank 500. The assertion is not "the system recovers" but "the system
// is legible when it breaks": "no signal for a thing that just failed" becomes a
// caught regression. Runs in-process against the fakes (no Docker/Loki/creds);
// the same x-fault-inject seam works against the live e2e stack for a Loki-
// backed Playwright variant later.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { SessionCapReachedError } from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionService.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'operator' };
const CR_ID = '00000000-0000-4000-8000-00000000d001';
const TICKET_ID = '00000000-0000-4000-8000-00000000db01';

function seedTicket(harness: TestHarness): void {
  const row: InteractiveTicketRow = {
    id: TICKET_ID,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'request_intake',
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
    createdAt: new Date('2026-06-01T00:00:00.000Z'),
    resolvedAt: null,
    resolvedByUserId: null,
  };
  harness.store.interactiveTickets.set(row.id, row);
}

describe('chaos legibility drills (C5)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  // The correlationId middleware echoes the caller's id on the response (I1: the same id tags the
  // request's span and its log lines), and mints one when the caller sent none.
  it('a successful request echoes the x-correlation-id it was sent, and mints one otherwise', async () => {
    const sent = await request(harness.app)
      .get('/api/clients')
      .set({ ...auth, 'x-correlation-id': 'corr_int_echo_1' });
    expect(sent.status).toBe(200);
    expect(sent.headers['x-correlation-id']).toBe('corr_int_echo_1');

    const minted = await request(harness.app).get('/api/clients').set(auth);
    expect(minted.status).toBe(200);
    expect(minted.headers['x-correlation-id']).toMatch(/^corr_/);
  });

  it('an injected 500 is legible: structured, correlated, with remediation', async () => {
    const res = await request(harness.app)
      .get('/api/diagnostics')
      .set({ ...auth, 'x-fault-inject': 'error-500', 'x-correlation-id': 'chaos-1' });

    expect(res.status).toBe(500);
    // The failure carries a machine-readable code, the SAME correlationId the
    // caller sent (so `logs corr chaos-1` would find it), and a remediation — an
    // AI can act on this without reading source.
    expect(res.body.error.code).toBe('INJECTED_FAULT');
    expect(res.body.error.correlationId).toBe('chaos-1');
    expect(res.headers['x-correlation-id']).toBe('chaos-1');
    expect(res.body.error.retriable).toBe(true);
    expect(res.body.error.remediation).toBeTruthy();
  });

  it('even an unhandled throw still yields a correlated envelope', async () => {
    const res = await request(harness.app)
      .get('/api/diagnostics')
      .set({ ...auth, 'x-fault-inject': 'throw', 'x-correlation-id': 'chaos-2' });
    expect(res.status).toBe(500);
    expect(res.body.error.correlationId).toBe('chaos-2');
    // A raw 500 hides the message but is still traceable by id.
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
  });

  it('an unknown fault is refused explicitly, never silently passed', async () => {
    const res = await request(harness.app)
      .get('/api/diagnostics')
      .set({ ...auth, 'x-fault-inject': 'bogus' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('UNKNOWN_FAULT');
  });

  it('a failed agent-session start is legible (typed code + remediation)', async () => {
    seedTicket(harness);
    harness.agentSessions.startError = new SessionCapReachedError(10);
    const res = await request(harness.app)
      .post(`/api/change-requests/${CR_ID}/tickets/${TICKET_ID}/session`)
      .set({ ...auth, 'x-correlation-id': 'chaos-3' });

    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('SESSION_CAP_REACHED');
    expect(res.body.error.retriable).toBe(true);
    expect(res.body.error.remediation).toBeTruthy();
    expect(res.body.error.correlationId).toBe('chaos-3');
  });
});
