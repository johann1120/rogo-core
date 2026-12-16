// cr-diagnosis-finds-the-cause Phase 4 — noise does not bury the cause. Through the oracle and
// the monitor wired to the in-memory ports: a restarted CR (from its first step and from a later
// one) passes, and a real violation is logged once across three sweeps, again only when the set
// of violations changes (4.1, 4.2).

import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { getLogger } from '../../src/logger.js';
import {
  resetInvariantReports,
  sweepInvariants,
} from '../../src/platform/features/invariants/invariantMonitor.js';
import { checkCrInvariantsForCr } from '../../src/platform/features/invariants/invariantOracle.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { installCrFixture } from '../_helpers/projected-cr-fixture.js';

import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

let store: InMemoryStore;
let error: MockInstance;
const CR_ID = 'cr-latch-1';

function crRow(id: string, status: string): ChangeRequest {
  const now = new Date('2026-10-27T00:00:00.000Z');
  return {
    id,
    repositoryId: TEST_IDS.repositoryId,
    crNumber: 812,
    slug: 'latch-cr',
    title: 'Latch CR',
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

// The CR live at `status`, its checkpoint in `generation` at `seq`.
function seedCr(status: string, generation = 1, seq = 100): void {
  store.changeRequests.set(CR_ID, crRow(CR_ID, status));
  installCrFixture(store, { crId: CR_ID, status });
  const projection = store.crProjections.get(CR_ID);
  if (projection === undefined) throw new Error('no checkpoint');
  projection.state.generation = generation;
  projection.state.seq = seq;
  store.crProjections.set(CR_ID, { ...projection, generation, seq });
}

let clock = Date.parse('2026-10-27T01:00:00.000Z');
function pushEdge(from: string, to: string, generation: number, seq: number): void {
  clock += 1000;
  store.eventLog.push({
    id: `evt-${String(clock)}`,
    eventType: 'cr.state.changed',
    changeRequestId: CR_ID,
    correlationId: 'corr-latch',
    occurredAt: new Date(clock),
    entityType: 'change_request',
    entityId: CR_ID,
    eventData: { fromStatus: from, toStatus: to, generation, seq },
    createdAt: new Date(clock),
  });
}
function pushFailed(generation: number): void {
  clock += 1000;
  store.eventLog.push({
    id: `evt-${String(clock)}`,
    eventType: 'cr.workflow.failed',
    changeRequestId: CR_ID,
    correlationId: 'corr-latch',
    occurredAt: new Date(clock),
    entityType: 'change_request',
    entityId: CR_ID,
    eventData: { generation },
    createdAt: new Date(clock),
  });
}

// Generation 1 ran to implementation and failed.
function firstRunFailed(): void {
  pushEdge('draft', 'requirements', 1, 1);
  pushEdge('requirements', 'design', 1, 2);
  pushEdge('design', 'design_review', 1, 3);
  pushEdge('design_review', 'planning', 1, 4);
  pushEdge('planning', 'plan_review', 1, 5);
  pushEdge('plan_review', 'implementation', 1, 6);
  pushEdge('implementation', 'failed', 1, 7);
  pushFailed(1);
}

function violationLines(): unknown[][] {
  return error.mock.calls.filter(
    (call) => typeof call[1] === 'string' && call[1].startsWith('invariant.violation'),
  );
}

beforeEach(() => {
  ({ store } = buildTestApp());
  clock = Date.parse('2026-10-27T01:00:00.000Z');
  resetInvariantReports();
  error = vi.spyOn(getLogger(), 'error');
});
afterEach(() => {
  error.mockRestore();
  resetInvariantReports();
  resetAllPorts();
});

describe('a failed CR restarted (4.2)', () => {
  it('restarted from design: no violation', async () => {
    seedCr('design_review', 2, 1);
    firstRunFailed();
    pushEdge('failed', 'design', 2, 0);
    pushEdge('design', 'design_review', 2, 1);

    expect(await checkCrInvariantsForCr(CR_ID)).toEqual([]);
  });

  it('restarted from a later step (a redo of it): no violation', async () => {
    seedCr('final_review', 2, 1);
    firstRunFailed();
    pushEdge('failed', 'implementation', 2, 0);
    pushEdge('implementation', 'final_review', 2, 1);

    expect(await checkCrInvariantsForCr(CR_ID)).toEqual([]);
  });

  it('the sweep logs nothing for a restarted CR', async () => {
    seedCr('design', 2, 0);
    firstRunFailed();
    pushEdge('failed', 'design', 2, 0);

    const r = await sweepInvariants();
    expect(r).toMatchObject({ scanned: 1, violations: 0, reported: 0 });
    expect(violationLines()).toEqual([]);
  });
});

describe('the monitor reports a violation once (4.1)', () => {
  it('logs a real violation once across three sweeps', async () => {
    seedCr('design');
    pushEdge('draft', 'requirements', 1, 1);
    pushEdge('requirements', 'design', 1, 2);
    pushEdge('design', 'completed', 1, 3); // not in CR_TRANSITIONS
    pushEdge('completed', 'design', 1, 4); // nor this

    const sweeps = [await sweepInvariants(), await sweepInvariants(), await sweepInvariants()];

    // Every sweep still finds both; only the first logs them.
    expect(sweeps.map((r) => r.violations)).toEqual([2, 2, 2]);
    expect(sweeps.map((r) => r.reported)).toEqual([2, 0, 0]);
    const lines = violationLines();
    expect(lines).toHaveLength(2);
    expect(lines.map((call) => (call[0] as { invariant: string }).invariant)).toEqual([
      'legal-transition',
      'legal-transition',
    ]);
  });

  it('logs again only when the set changes: a new edge logs alone', async () => {
    seedCr('design');
    pushEdge('draft', 'requirements', 1, 1);
    pushEdge('requirements', 'design', 1, 2);
    pushEdge('design', 'completed', 1, 3);
    pushEdge('completed', 'design', 1, 4);
    await sweepInvariants();
    await sweepInvariants();
    expect(violationLines()).toHaveLength(2);

    // A second, distinct illegal edge: the same from/to at another time.
    pushEdge('design', 'completed', 1, 5);
    pushEdge('completed', 'design', 1, 6);
    const r = await sweepInvariants();
    expect(r).toMatchObject({ violations: 4, reported: 2 });
    expect(violationLines()).toHaveLength(4);

    await sweepInvariants();
    expect(violationLines()).toHaveLength(4);
  });

  it('keys by the edge, not its index: an earlier event moving the index does not re-log', async () => {
    seedCr('design');
    pushEdge('requirements', 'design', 1, 2);
    pushEdge('design', 'completed', 1, 3);
    pushEdge('completed', 'design', 1, 4);
    await sweepInvariants();
    const logged = violationLines().length;
    expect(logged).toBeGreaterThan(0);

    // An earlier edge appears in the log (the oracle's generation filter can do the same), so
    // every later edge's index shifts by one.
    const earlier: EventLogRow = {
      id: 'evt-earlier',
      eventType: 'cr.state.changed',
      changeRequestId: CR_ID,
      correlationId: 'corr-latch',
      occurredAt: new Date('2026-10-27T00:30:00.000Z'),
      entityType: 'change_request',
      entityId: CR_ID,
      eventData: { fromStatus: 'draft', toStatus: 'requirements', generation: 1, seq: 1 },
      createdAt: new Date('2026-10-27T00:30:00.000Z'),
    };
    store.eventLog.unshift(earlier);
    await sweepInvariants();
    expect(violationLines()).toHaveLength(logged);
  });

  it('a violation that clears and comes back is logged again', async () => {
    seedCr('design');
    pushEdge('draft', 'requirements', 1, 1);
    pushEdge('requirements', 'design', 1, 2);
    pushEdge('design', 'completed', 1, 3);
    pushEdge('completed', 'design', 1, 4);
    await sweepInvariants();
    const bad = store.eventLog.splice(2, 2);
    expect((await sweepInvariants()).violations).toBe(0);
    store.eventLog.push(...bad);
    await sweepInvariants();
    expect(violationLines()).toHaveLength(4);
  });
});
