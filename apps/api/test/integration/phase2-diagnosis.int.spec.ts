// Phase 2 — the diagnosis surfaces (B5 workflow-status, B4 session read model,
// D4 /diagnostics, B3 flight-recorder live-pull + client-error dump). Driven
// against the fakes on the harness; no Temporal, no SDK, no Docker.

import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import type {
  SessionEvent,
  SessionEventBody,
} from '../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import type {
  AgentSessionBridge,
  AgentSessionInspection,
} from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import {
  registerAgentSessionBridge,
  resetAgentSessionBridge,
} from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { getWorkflowEngine } from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { setProjectedControlFixture } from '../_helpers/cr-state-controls.js';

import { sessionEvent } from '../_helpers/session-events.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const NOW = '2026-08-26T00:00:00.000Z';

const auth = { 'x-test-user': 'operator' };
const CR_ID = '00000000-0000-4000-8000-00000000c001';
const TICKET_ID = '00000000-0000-4000-8000-00000000aa01';

function seedTicket(harness: TestHarness, over: Partial<InteractiveTicketRow> = {}): string {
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
    createdAt: new Date('2026-06-01T00:00:00.000Z'),
    resolvedAt: null,
    resolvedByUserId: null,
    ...over,
  };
  harness.store.interactiveTickets.set(row.id, row);
  return row.id;
}

async function createCr(harness: TestHarness): Promise<string> {
  const res = await request(harness.app)
    .post('/api/dev/change-requests')
    .set(auth)
    .send({ repositoryId: TEST_IDS.repositoryId, title: 'ws', requirements: 'r' });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

// A stub bridge reporting liveness + inspection — the seam D4 reads through
// (the default harness wires no real bridge). The TRANSCRIPT no longer comes
// from here: B4's snapshot/events read the persisted log, so a test seeds that
// directly with seedTranscript().
function stubBridge(opts: { attached?: boolean; inspect?: AgentSessionInspection[] }): void {
  registerAgentSessionBridge({
    isAttached: () => opts.attached ?? false,
    inspect: () => opts.inspect ?? [],
  } as unknown as AgentSessionBridge);
}

// Append bodies to the ticket's log, as the bridge would.
async function seedTranscript(ticketId: string, bodies: SessionEventBody[]): Promise<void> {
  const log = getAgentSessionLog();
  for (const body of bodies) {
    await log.append(ticketId, { ...body, id: randomUUID(), turnId: 't1', ts: NOW });
  }
}

describe('Phase 2 diagnosis surfaces', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    resetAgentSessionBridge();
  });

  // ── B5 workflow-status ─────────────────────────────────────────────────────

  describe('GET /:id/workflow-status (B5)', () => {
    it('reports the durable draft projection when the workflow was never started', async () => {
      const id = await createCr(harness);
      const query = vi
        .spyOn(getWorkflowEngine(), 'query')
        .mockRejectedValue(new Error('Temporal unavailable'));
      const res = await request(harness.app)
        .get(`/api/change-requests/${id}/workflow-status`)
        .set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        source: 'projection',
        workflowId: null,
        generation: 0,
        seq: 0,
        updatedAt: expect.any(String),
        status: { status: 'draft' },
        progress: { status: 'draft', totalPhases: 0, completedPhaseCount: 0 },
      });
      expect(query).not.toHaveBeenCalled();
    });

    it('returns projected position and progress while Temporal queries are unavailable', async () => {
      const id = await createCr(harness);
      const start = await request(harness.app).post(`/api/change-requests/${id}/start`).set(auth);
      expect(start.status).toBe(202);
      // The fake engine runs no workflow code, so the status write the real
      // workflow makes on entry never happens — mimic it: a started CR is
      // one that has left `draft`.
      const cr = harness.store.changeRequests.get(id);
      if (cr) harness.store.changeRequests.set(id, { ...cr, status: 'design' });
      for (let number = 1; number <= 3; number += 1) {
        const phaseId = `phase-${String(number)}`;
        harness.store.implementationPhases.set(phaseId, {
          id: phaseId,
          changeRequestId: id,
          phaseNumber: number,
          phaseName: phaseId,
          status: number === 1 ? 'completed' : 'pending',
          description: null,
          commitSha: null,
        });
      }
      setProjectedControlFixture(harness.store, id, { status: 'design', stepIndex: 2 });
      const query = vi
        .spyOn(getWorkflowEngine(), 'query')
        .mockRejectedValue(new Error('Temporal unavailable'));

      const res = await request(harness.app)
        .get(`/api/change-requests/${id}/workflow-status`)
        .set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data.source).toBe('projection');
      expect(res.body.data.workflowId).toBe(`cr-${id}`);
      expect(res.body.data.status).toMatchObject({
        status: 'design',
        currentStepIndex: 2,
        currentPhaseId: null,
      });
      expect(res.body.data.progress).toMatchObject({ totalPhases: 3, completedPhaseCount: 1 });
      expect(res.body.data).toMatchObject({
        generation: 0,
        seq: expect.any(Number),
        updatedAt: expect.any(String),
      });
      expect(query).not.toHaveBeenCalled();
    });

    it('404 on unknown CR id', async () => {
      const res = await request(harness.app)
        .get('/api/change-requests/00000000-0000-4000-8000-0000000000ff/workflow-status')
        .set(auth);
      expect(res.status).toBe(404);
    });
  });

  // ── B4 session read model ──────────────────────────────────────────────────

  describe('session snapshot + events (B4)', () => {
    const base = `/api/change-requests/${CR_ID}/tickets/${TICKET_ID}`;

    it('snapshot folds the logged transcript into a session state + cursor', async () => {
      seedTicket(harness);
      stubBridge({ attached: true });
      await seedTranscript(TICKET_ID, [
        sessionEvent.status('thinking'),
        sessionEvent.started('sdk-1'),
        sessionEvent.toolStarted('t1', 'Edit'),
        sessionEvent.ended(),
      ]);

      const res = await request(harness.app).get(`${base}/session/snapshot`).set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data.ticketId).toBe(TICKET_ID);
      expect(res.body.data.correlationId).toBe('corr-1');
      expect(res.body.data.attached).toBe(true);
      expect(res.body.data.loggedEvents).toBe(4);
      // The cursor is the last event's seq, not a count of a buffer.
      expect(res.body.data.cursor).toBe(4);
      expect(res.body.data.state.status).toBe('ended');
      expect(res.body.data.state.lastTool).toBe('Edit');
    });

    it('events?since= returns only events after that seq', async () => {
      seedTicket(harness);
      await seedTranscript(TICKET_ID, [
        sessionEvent.started('sdk-1'),
        sessionEvent.text('one'),
        sessionEvent.text('two'),
      ]);

      const res = await request(harness.app).get(`${base}/session/events?since=1`).set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data.events.map((e: SessionEvent) => e.kind)).toEqual([
        'agent.text',
        'agent.text',
      ]);
      expect(res.body.data.cursor).toBe(3);
      expect(res.body.data.hasMore).toBe(false);
    });

    it('events?limit= pages, and says when there is more', async () => {
      seedTicket(harness);
      await seedTranscript(TICKET_ID, [
        sessionEvent.text('one'),
        sessionEvent.text('two'),
        sessionEvent.text('three'),
      ]);

      const first = await request(harness.app)
        .get(`${base}/session/events?since=0&limit=2`)
        .set(auth);
      expect(first.status).toBe(200);
      expect(first.body.data.events).toHaveLength(2);
      expect(first.body.data.cursor).toBe(2);
      expect(first.body.data.hasMore).toBe(true);

      const next = await request(harness.app)
        .get(`${base}/session/events?since=2&limit=2`)
        .set(auth);
      expect(next.body.data.events).toHaveLength(1);
      expect(next.body.data.hasMore).toBe(false);
    });

    it('the transcript outlives the session — a snapshot after terminal still has it', async () => {
      seedTicket(harness);
      // No bridge attached at all: the old in-memory backlog was gone by now.
      await seedTranscript(TICKET_ID, [
        { kind: 'owner.text', actor: 'owner', text: 'add a license file' },
        sessionEvent.text('done'),
        sessionEvent.ended(),
      ]);

      const res = await request(harness.app).get(`${base}/session/events`).set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data.events.map((e: SessionEvent) => e.kind)).toEqual([
        'owner.text',
        'agent.text',
        'session.status',
      ]);
    });

    it('snapshot with nothing logged returns an unknown/empty state', async () => {
      seedTicket(harness);
      const res = await request(harness.app).get(`${base}/session/snapshot`).set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data.attached).toBe(false);
      expect(res.body.data.loggedEvents).toBe(0);
      expect(res.body.data.state.status).toBe('unknown');
    });

    it('400 on a negative since cursor', async () => {
      seedTicket(harness);
      const res = await request(harness.app).get(`${base}/session/events?since=-1`).set(auth);
      expect(res.status).toBe(400);
    });

    it('404 when the ticket is not on the named CR', async () => {
      seedTicket(harness, { changeRequestId: '00000000-0000-4000-8000-00000000c999' });
      const res = await request(harness.app).get(`${base}/session/snapshot`).set(auth);
      expect(res.status).toBe(404);
    });
  });

  // ── D4 /diagnostics ────────────────────────────────────────────────────────

  describe('GET /api/diagnostics (D4)', () => {
    it('reports session cap headroom, attached relays, and open interactive tickets', async () => {
      seedTicket(harness);
      await harness.agentSessions.startForTicket(TICKET_ID);
      stubBridge({
        inspect: [
          { ticketId: TICKET_ID, correlationId: 'corr-1', relayedEvents: 3, idleTimerActive: true },
        ],
      });

      const res = await request(harness.app).get('/api/diagnostics').set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data.sessions.cap).toBe(10);
      expect(res.body.data.sessions.active).toBe(1);
      expect(res.body.data.sessions.headroom).toBe(9);
      expect(res.body.data.sessions.attached).toEqual([
        { ticketId: TICKET_ID, correlationId: 'corr-1', relayedEvents: 3, idleTimerActive: true },
      ]);
      expect(res.body.data.openInteractiveTickets).toEqual([
        expect.objectContaining({ ticketId: TICKET_ID, crId: CR_ID, correlationId: 'corr-1' }),
      ]);
    });
  });

  // ── B3 flight recorder ─────────────────────────────────────────────────────

  describe('flight recorder (B3)', () => {
    it('GET /api/debug/flight-recorder/:id returns the live buffer', async () => {
      harness.flightRecorder.record('corr-xyz', 'relay.event', { kind: 'tool_use' });
      harness.flightRecorder.record('corr-xyz', 'relay.event', { kind: 'done' });

      const res = await request(harness.app).get('/api/debug/flight-recorder/corr-xyz').set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data.correlationId).toBe('corr-xyz');
      expect(res.body.data.entryCount).toBe(2);
      expect(res.body.data.entries.map((e: { kind: string }) => e.kind)).toEqual([
        'relay.event',
        'relay.event',
      ]);
    });

    it('a client-reported browser error flushes the buffer (dump)', async () => {
      harness.flightRecorder.record('corr-dump', 'relay.event', { kind: 'tool_use' });

      const res = await request(harness.app)
        .post('/api/client-events')
        .set({ ...auth, 'x-correlation-id': 'corr-dump' })
        .send({ event: 'window.onerror', level: 'error', data: { message: 'boom' } });
      expect(res.status).toBe(204);

      expect(harness.flightRecorder.dumps).toHaveLength(1);
      expect(harness.flightRecorder.dumps[0]).toMatchObject({
        correlationId: 'corr-dump',
        reason: 'client_error:window.onerror',
      });
    });

    it('a non-error client event does NOT flush', async () => {
      harness.flightRecorder.record('corr-quiet', 'relay.event', { kind: 'tool_use' });
      await request(harness.app)
        .post('/api/client-events')
        .set({ ...auth, 'x-correlation-id': 'corr-quiet' })
        .send({ event: 'client.state.refresh_requested', data: {} });
      expect(harness.flightRecorder.dumps).toHaveLength(0);
    });
  });
});
