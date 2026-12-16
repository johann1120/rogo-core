// K1 — the read-only triage agent wired to the real ports (in-memory fakes).
// Proves the evidence gatherer pulls the typed bundle across the spines (event
// log, workflow status, invariants, staleness, injected logs) and that the
// verdict + route reflect it. TRIAGE_LLM is off in the fakes gate, so the verdict
// is the deterministic heuristic (the SDK is never imported).

import type { Server } from 'node:http';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { triageCr } from '../../src/platform/features/triage/triage.js';
import type {
  LogFetcher,
  TriageLogSlice,
} from '../../src/platform/features/triage/triageEvidence.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { getWorkflowEngine } from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { setProjectedControlFixture } from '../_helpers/cr-state-controls.js';

import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

let store: InMemoryStore;
let app: Server;
const CR_ID = 'cr-triage-1';
const WORKFLOW_ID = `cr-${CR_ID}`;
const auth = { 'x-test-user': 'tester' };

// A log fetcher stub — the gatherer's Loki dependency, injected so the test never
// touches the network. Mirrors the "logs unavailable" and "errors present" cases.
function logs(over: Partial<TriageLogSlice> = {}): LogFetcher {
  return (correlationIds) =>
    Promise.resolve({
      available: true,
      correlationIds,
      lineCount: 5,
      errorLineCount: 0,
      sampleErrors: [],
      ...over,
    });
}

function crRow(status: string, over: Partial<ChangeRequest> = {}): ChangeRequest {
  const now = new Date('2026-06-01T00:00:00.000Z');
  return {
    id: CR_ID,
    repositoryId: TEST_IDS.repositoryId,
    crNumber: 42,
    slug: 'triage-cr',
    title: 'Triage CR',
    description: null,
    status,
    targetBranch: 'develop',
    autoMerge: true,
    featureBranchName: null,
    worktreePath: null,
    kind: null,
    prUrl: null,
    createdBy: null,
    createdAt: now,
    updatedAt: now,
    revision: 0,
    ...over,
  };
}

let clock = Date.parse('2026-06-01T01:00:00.000Z');
function pushStateChanged(from: string, to: string): void {
  clock += 1000;
  const row: EventLogRow = {
    id: `evt-${String(clock)}`,
    eventType: 'cr.state.changed',
    changeRequestId: CR_ID,
    correlationId: 'corr-triage',
    occurredAt: new Date(clock),
    entityType: 'change_request',
    entityId: CR_ID,
    eventData: { fromStatus: from, toStatus: to },
    createdAt: new Date(clock),
  };
  store.eventLog.push(row);
}

// A durable checkpoint is the workflow status source; no Temporal query fixture is needed.
function projectedWorkflow(status: string): void {
  setProjectedControlFixture(store, CR_ID, { status });
  const projection = store.crProjections.get(CR_ID);
  if (projection === undefined) throw new Error('missing triage checkpoint');
  store.crProjections.set(CR_ID, { ...projection, updatedAt: new Date(clock).toISOString() });
}

function seedHealthy(): void {
  // Events just now, so the CR isn't stale against the wall clock the staleness
  // derivation reads — the fixed past clock would read as "stuck".
  clock = Date.now() - 60_000;
  store.changeRequests.set(CR_ID, crRow('design'));
  pushStateChanged('draft', 'requirements');
  pushStateChanged('requirements', 'design');
  projectedWorkflow('design');
}

beforeEach(() => {
  ({ store, app } = buildTestApp());
  clock = Date.parse('2026-06-01T01:00:00.000Z');
});
afterEach(() => {
  resetAllPorts();
});

describe('triageCr — evidence gathering', () => {
  it('gathers the typed bundle across the spines for a healthy CR', async () => {
    seedHealthy();
    const report = await triageCr(CR_ID, logs());

    expect(report.evidence.eventLog.count).toBe(2);
    expect(report.evidence.eventLog.transitions).toEqual([
      { from: 'draft', to: 'requirements' },
      { from: 'requirements', to: 'design' },
    ]);
    expect(report.evidence.eventLog.correlationIds).toEqual(['corr-triage']);
    expect(report.evidence.workflow).toMatchObject({
      source: 'projection',
      workflowId: WORKFLOW_ID,
      generation: 0,
      seq: expect.any(Number),
      updatedAt: expect.any(String),
      status: { status: 'design' },
    });
    expect(report.evidence.invariants.ok).toBe(true);
    expect(report.evidence.staleness.stale).toBe(false);
    expect(report.evidence.logs.available).toBe(true);
    expect(report.verdict.severity).toBe('info');
  });

  it('reads durable evidence when Temporal status queries are unavailable', async () => {
    seedHealthy();
    const query = vi
      .spyOn(getWorkflowEngine(), 'query')
      .mockRejectedValue(new Error('Temporal unavailable'));
    const report = await triageCr(CR_ID, logs());
    expect(report.evidence.workflow.source).toBe('projection');
    expect(report.evidence.invariants.ok).toBe(true);
    expect(report.verdict.severity).toBe('info');
    expect(query).not.toHaveBeenCalled();
  });

  it('reports a proven compatibility status mismatch against the current checkpoint', async () => {
    seedHealthy();
    const cr = store.changeRequests.get(CR_ID);
    if (cr === undefined) throw new Error('missing triage CR');
    store.changeRequests.set(CR_ID, { ...cr, status: 'implementation' });
    const report = await triageCr(CR_ID, logs());
    expect(report.evidence.invariants.violations).toContainEqual(
      expect.objectContaining({
        invariant: 'status-parity',
        message: 'compatibility status implementation differs from checkpoint design',
      }),
    );
    expect(report.verdict).toMatchObject({
      severity: 'high',
      suspectedComponent: 'snapshot read model',
      confidence: 'high',
    });
  });

  it('rates a stuck (stale) CR as high', async () => {
    store.changeRequests.set(CR_ID, crRow('implementation'));
    pushStateChanged('draft', 'requirements');
    pushStateChanged('requirements', 'design');
    pushStateChanged('design', 'implementation');
    // The events sit on the fixed past clock → stale past the default 10m threshold.
    projectedWorkflow('implementation');

    const report = await triageCr(CR_ID, logs());
    expect(report.evidence.staleness.stale).toBe(true);
    expect(report.verdict.severity).toBe('high');
  });

  it('reports logs unavailable without failing when Loki is off', async () => {
    seedHealthy();
    const report = await triageCr(CR_ID, () =>
      Promise.resolve({
        available: false,
        note: 'LOKI_URL not configured',
        correlationIds: [],
        lineCount: 0,
        errorLineCount: 0,
        sampleErrors: [],
      }),
    );
    expect(report.evidence.logs.available).toBe(false);
    expect(report.evidence.logs.note).toContain('LOKI_URL');
    // A missing log spine must not manufacture a false verdict.
    expect(report.verdict.severity).toBe('info');
  });
});

describe('GET /api/debug/triage/:crId', () => {
  it('returns the verdict + evidence for a known CR', async () => {
    seedHealthy();
    const res = await request(app).get(`/api/debug/triage/${CR_ID}`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.crId).toBe(CR_ID);
    expect(res.body.data.verdict.severity).toBe('info');
    expect(res.body.data.evidence.eventLog.count).toBe(2);
  });

  it('404s for an unknown CR (no silent empty report)', async () => {
    const res = await request(app).get('/api/debug/triage/does-not-exist').set(auth);
    expect(res.status).toBe(404);
  });
});
