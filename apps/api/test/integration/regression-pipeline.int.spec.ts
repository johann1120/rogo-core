import { createCrState } from '../../src/change-requests/core/state/index.js';
// K3 (path a) — trace reconstruction wired to the real ports (in-memory fakes).
// Proves reconstructCrTrace folds the durable event log + CR row into the exact
// chronological trace the generator pins, and 404s an unknown CR.

import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkflowEventType } from '../../src/change-requests/core/domain/workflow.js';
import { renderTraceRegressionSpec } from '../../src/change-requests/features/regression-pipeline/generateRegressionTest.js';
import { reconstructCrTrace } from '../../src/change-requests/features/regression-pipeline/reconstructTrace.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

let store: InMemoryStore;
const CR_ID = 'cr-regr-1';

function crRow(status: string): ChangeRequest {
  const now = new Date('2026-06-01T00:00:00.000Z');
  return {
    id: CR_ID,
    repositoryId: TEST_IDS.repositoryId,
    crNumber: 99,
    slug: 'regression-cr',
    title: 'Regression CR',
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

const BASE = Date.parse('2026-06-01T01:00:00.000Z');
let clock = BASE;
// Push an event at an EXPLICIT millisecond offset from BASE — so a test can seed
// events out of insertion order and prove the reconstruction sorts by occurredAt.
function pushAt(offsetMs: number, type: WorkflowEventType, data: Record<string, unknown>): void {
  const at = new Date(BASE + offsetMs);
  const row: EventLogRow = {
    id: `evt-${String(offsetMs)}`,
    eventType: type,
    changeRequestId: CR_ID,
    correlationId: 'corr-regr',
    occurredAt: at,
    entityType: 'change_request',
    entityId: CR_ID,
    eventData: data,
    createdAt: at,
  };
  store.eventLog.push(row);
}
// Append in chronological order (monotonic clock) — the common case.
function push(type: WorkflowEventType, data: Record<string, unknown>): void {
  clock += 1000;
  pushAt(clock - BASE, type, data);
}

beforeEach(() => {
  ({ store } = buildTestApp() as { store: InMemoryStore; app: Server });
  clock = Date.parse('2026-06-01T01:00:00.000Z');
  const state = createCrState({ crId: CR_ID, correlationId: 'c' });
  state.seq = 2;
  state.steps = {
    'cr/design': {
      stepIndex: 0,
      kind: 'activity',
      statusOnEntry: 'design',
      activityType: 'designer',
      status: 'running',
      cycle: 1,
    },
  };
  state.position = {
    ...state.position,
    crStepKey: 'cr/design',
    crStepIndex: 0,
    cycle: 1,
    activityType: 'designer',
  };
  store.crProjections.set(CR_ID, {
    state,
    generation: 0,
    seq: 2,
    updatedAt: '2026-06-01T01:00:00.000Z',
  });
});
afterEach(() => {
  resetAllPorts();
});

describe('reconstructCrTrace', () => {
  it('reconstructs the chronological trace + transition path from the event log', async () => {
    store.changeRequests.set(CR_ID, crRow('design'));
    // Insert out of chronological order (the later edge first) to prove the
    // reconstruction sorts by occurredAt, not insertion order.
    pushAt(2000, 'cr.state.changed', { fromStatus: 'requirements', toStatus: 'design' });
    pushAt(1000, 'cr.state.changed', { fromStatus: 'draft', toStatus: 'requirements' });

    const trace = await reconstructCrTrace(CR_ID);
    expect(trace.crNumber).toBe(99);
    expect(trace.finalStatus).toBe('design');
    // Replay seed = the first transition's fromStatus.
    expect(trace.initialStatus).toBe('draft');
    expect(trace.eventCount).toBe(2);
    // Sorted chronological → draft→requirements first.
    expect(trace.transitions).toEqual([
      { from: 'draft', to: 'requirements' },
      { from: 'requirements', to: 'design' },
    ]);
    expect(trace.events[0]?.type).toBe('cr.state.changed');
  });

  it('feeds a generator that embeds the reconstructed events + initial/final status', async () => {
    store.changeRequests.set(CR_ID, crRow('design'));
    push('cr.state.changed', { fromStatus: 'draft', toStatus: 'requirements' });
    push('cr.state.changed', { fromStatus: 'requirements', toStatus: 'design' });

    const trace = await reconstructCrTrace(CR_ID);
    const src = renderTraceRegressionSpec(trace, { mintedAt: '2026-07-01T00:00:00.000Z' });
    expect(src).toContain("const CHECKPOINT: CrSnapshot['projection'] = ");
    expect(src).toContain('const FINAL_STATUS: CrStatus = "design";');
    expect(src).toContain('expect(current.projection).toEqual(CHECKPOINT)');
    expect(src).toContain('"toStatus": "design"');
    expect(src).toContain('regression: CR #99 Regression CR');
  });

  it('reads final progress from the checkpoint even when the row and last event disagree', async () => {
    store.changeRequests.set(CR_ID, crRow('failed'));
    push('cr.state.changed', { fromStatus: 'design', toStatus: 'completed' });
    const trace = await reconstructCrTrace(CR_ID);
    expect(trace.finalStatus).toBe('design');
    expect(trace.checkpoint.seq).toBe(2);
    expect(trace.checkpoint.state.position.crStepKey).toBe('cr/design');
  });
  it('refuses to mint current progress without its projection', async () => {
    store.changeRequests.set(CR_ID, crRow('design'));
    store.crProjections.delete(CR_ID);
    await expect(reconstructCrTrace(CR_ID)).rejects.toThrow('missing CR checkpoint');
  });

  it('throws notFound for an unknown CR (no silent empty trace)', async () => {
    await expect(reconstructCrTrace('does-not-exist')).rejects.toMatchObject({ statusCode: 404 });
  });
});
