import { installCrFixture } from '../_helpers/projected-cr-fixture.js';
// J4 — the invariant oracle wired to the real ports (in-memory fakes). Proves
// the orchestrator gathers a CR's events + snapshot status and runs the pure
// predicates over them.
// Phase 10 — the monitor sweep walks change_requests (every page).

import type { Server } from 'node:http';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkflowEventType } from '../../src/change-requests/core/domain/workflow.js';
import { sweepInvariants } from '../../src/platform/features/invariants/invariantMonitor.js';
import { checkCrInvariantsForCr } from '../../src/platform/features/invariants/invariantOracle.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

let store: InMemoryStore;
let app: Server;
const CR_ID = 'cr-oracle-1';
const auth = { 'x-test-user': 'tester' };

function crRow(id: string, status: string): ChangeRequest {
  const now = new Date('2026-06-01T00:00:00.000Z');
  return {
    id,
    repositoryId: TEST_IDS.repositoryId,
    crNumber: 777,
    slug: 'oracle-cr',
    title: 'Oracle CR',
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
  };
}

function seedCr(status: string): void {
  store.changeRequests.set(CR_ID, crRow(CR_ID, status));
  installCrFixture(store, { crId: CR_ID, status });
}

let clock = Date.parse('2026-06-01T01:00:00.000Z');
function pushStateChanged(from: string, to: string): void {
  clock += 1000;
  const row: EventLogRow = {
    id: `evt-${String(clock)}`,
    eventType: 'cr.state.changed',
    changeRequestId: CR_ID,
    correlationId: 'corr-oracle',
    occurredAt: new Date(clock),
    entityType: 'change_request',
    entityId: CR_ID,
    eventData: { fromStatus: from, toStatus: to },
    createdAt: new Date(clock),
  };
  store.eventLog.push(row);
}
function pushEvent(type: WorkflowEventType, data: Record<string, unknown> = {}): void {
  clock += 1000;
  store.eventLog.push({
    id: `evt-${String(clock)}`,
    eventType: type,
    changeRequestId: CR_ID,
    correlationId: 'corr-oracle',
    occurredAt: new Date(clock),
    entityType: 'change_request',
    entityId: CR_ID,
    eventData: data,
    createdAt: new Date(clock),
  });
}

beforeEach(() => {
  ({ store, app } = buildTestApp());
  clock = Date.parse('2026-06-01T01:00:00.000Z');
});
afterEach(() => {
  resetAllPorts();
});

describe('checkCrInvariantsForCr', () => {
  it('returns no violations for a healthy, consistent CR', async () => {
    seedCr('design');
    pushStateChanged('draft', 'requirements');
    pushStateChanged('requirements', 'design');

    expect(await checkCrInvariantsForCr(CR_ID)).toEqual([]);
  });

  it('flags a status-parity divergence (snapshot != event-derived)', async () => {
    seedCr('implementation'); // compatibility row differs from its checkpoint
    installCrFixture(store, { crId: CR_ID, status: 'design' });
    pushStateChanged('draft', 'requirements');
    pushStateChanged('requirements', 'design'); // events only reach design

    const v = await checkCrInvariantsForCr(CR_ID);
    expect(v.some((x) => x.invariant === 'status-parity')).toBe(true);
  });

  it('flags an illegal transition in the event log', async () => {
    seedCr('completed');
    pushStateChanged('draft', 'completed'); // not in CR_TRANSITIONS
    pushEvent('cr.workflow.completed');

    const v = await checkCrInvariantsForCr(CR_ID);
    expect(v.some((x) => x.invariant === 'legal-transition')).toBe(true);
  });

  it('checks phase identities in the checkpoint rather than querying a second progress owner', async () => {
    seedCr('implementation');
    const projection = store.crProjections.get(CR_ID);
    if (projection === undefined) throw new Error('no checkpoint');
    projection.state.phases = [
      { id: 'phase-1', number: 1, name: 'one', description: null, status: 'completed' },
      { id: 'phase-1', number: 2, name: 'duplicate', description: null, status: 'pending' },
    ];
    const violations = await checkCrInvariantsForCr(CR_ID);
    expect(violations).toContainEqual(
      expect.objectContaining({ invariant: 'cr-state', message: 'phase identities repeat' }),
    );
  });

  it('checks a checkpoint while the workflow is unavailable', async () => {
    seedCr('design');
    store.workflowQueryResults.clear();
    expect(await checkCrInvariantsForCr(CR_ID)).toEqual([]);
  });
});

describe('GET /api/debug/invariants/:crId', () => {
  it('returns ok:true with no violations for a healthy CR', async () => {
    seedCr('design');
    pushStateChanged('draft', 'requirements');
    pushStateChanged('requirements', 'design');

    const res = await request(app).get(`/api/debug/invariants/${CR_ID}`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ crId: CR_ID, ok: true, violations: [] });
  });

  it('returns ok:false with the violations for an inconsistent CR', async () => {
    seedCr('implementation');
    installCrFixture(store, { crId: CR_ID, status: 'design' });
    pushStateChanged('draft', 'requirements');
    pushStateChanged('requirements', 'design');

    const res = await request(app).get(`/api/debug/invariants/${CR_ID}`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.ok).toBe(false);
    expect(
      res.body.data.violations.some((v: { invariant: string }) => v.invariant === 'status-parity'),
    ).toBe(true);
  });

  it('404s for an unknown CR (no silent empty result)', async () => {
    const res = await request(app).get('/api/debug/invariants/does-not-exist').set(auth);
    expect(res.status).toBe(404);
  });
});

describe('sweepInvariants (the monitor mode)', () => {
  it('scans only live (non-terminal) CRs and counts violations', async () => {
    // One inconsistent live CR…
    seedCr('implementation');
    installCrFixture(store, { crId: CR_ID, status: 'design' });
    pushStateChanged('draft', 'requirements'); // events reach only "requirements"
    // …and a terminal CR that must be skipped even if it were inconsistent.
    store.changeRequests.set('cr-done', crRow('cr-done', 'completed'));

    const r = await sweepInvariants();
    expect(r.scanned).toBe(1); // terminal CR excluded
    expect(r.crsWithViolations).toBe(1);
    expect(r.violations).toBeGreaterThanOrEqual(1);
  });

  it('reports a clean sweep when every live CR is consistent', async () => {
    seedCr('design');
    pushStateChanged('draft', 'requirements');
    pushStateChanged('requirements', 'design');

    const r = await sweepInvariants();
    expect(r).toMatchObject({ scanned: 1, crsWithViolations: 0, violations: 0 });
  });

  it('skips drafts (no workflow yet)', async () => {
    seedCr('design');
    pushStateChanged('draft', 'requirements');
    pushStateChanged('requirements', 'design');
    store.changeRequests.set('cr-draft', crRow('cr-draft', 'draft'));

    const r = await sweepInvariants();
    expect(r.scanned).toBe(1);
  });

  it('pages through every change request — more than one list page is scanned', async () => {
    const total = 105; // > the list port's 100-row page cap
    for (let i = 0; i < total; i += 1) {
      const id = `cr-page-${String(i).padStart(3, '0')}`;
      store.changeRequests.set(id, crRow(id, 'design'));
    }
    const r = await sweepInvariants();
    expect(r.scanned).toBe(total);
  });
});
