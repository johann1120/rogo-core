// A wedged workflow is pushed to a person (_plans/developer-loop-speed-and-judge-convergence.md
// 7.1). Through the monitor wired to the in-memory ports and the fake engine: the sweep alone —
// no page, no pipeline view, no system status read — asks every in-flight change request's
// workflow whether its task replays, logs `workflow.task.failing` on every sweep while one cannot,
// and `workflow.task.recovered` once when it clears. The last sweep is what the `workflows.replay`
// check reads.

import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { workflowIdFor } from '../../src/change-requests/core/domain/workflow-id.js';
import { getLogger } from '../../src/logger.js';
import { WorkflowTaskSweepReadinessCheck } from '../../src/platform/core/health/WorkflowTaskSweepReadinessCheck.js';
import {
  resetInvariantReports,
  sweepInvariants,
} from '../../src/platform/features/invariants/invariantMonitor.js';
import {
  lastWorkflowTaskSweep,
  resetWorkflowTaskSweep,
} from '../../src/platform/features/invariants/workflowTaskSweep.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { getWorkflowEngine } from '../../src/shared/core/ports/WorkflowEngine.port.js';

import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

let store: InMemoryStore;
let error: MockInstance;
let info: MockInstance;

function crRow(id: string, crNumber: number, status: string): ChangeRequest {
  const now = new Date('2026-10-27T00:00:00.000Z');
  return {
    id,
    repositoryId: TEST_IDS.repositoryId,
    crNumber,
    slug: `wedged-${String(crNumber)}`,
    title: 'Wedged CR',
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

function wedge(crId: string, attempt: number, reason: string | null): void {
  store.stuckWorkflows ??= new Map();
  store.stuckWorkflows.set(workflowIdFor(crId), { attempt, reason });
}

function unwedge(crId: string): void {
  store.stuckWorkflows?.delete(workflowIdFor(crId));
}

function lines(spy: MockInstance, msg: string): Record<string, unknown>[] {
  return spy.mock.calls
    .filter((call) => call[1] === msg)
    .map((call) => call[0] as Record<string, unknown>);
}

const failingLines = () => lines(error, 'workflow.task.failing');
const recoveredLines = () => lines(info, 'workflow.task.recovered');

beforeEach(() => {
  ({ store } = buildTestApp());
  resetInvariantReports();
  resetWorkflowTaskSweep();
  error = vi.spyOn(getLogger(), 'error');
  info = vi.spyOn(getLogger(), 'info');
  store.changeRequests.set('cr-wedged', crRow('cr-wedged', 12, 'implementation'));
  store.changeRequests.set('cr-fine', crRow('cr-fine', 13, 'design'));
  store.changeRequests.set('cr-draft', crRow('cr-draft', 14, 'draft'));
});
afterEach(() => {
  error.mockRestore();
  info.mockRestore();
  resetInvariantReports();
  resetWorkflowTaskSweep();
  resetAllPorts();
});

describe('the sweep asks every in-flight workflow (7.1)', () => {
  it('a stuck CR logs workflow.task.failing on a sweep with no page or status request', async () => {
    wedge('cr-wedged', 5, 'Nondeterminism error: activity type mismatch');
    const health = vi.spyOn(getWorkflowEngine(), 'health');

    const r = await sweepInvariants();

    // The two started CRs are asked; the draft has no workflow.
    const asked = health.mock.calls.map(([id]) => id);
    expect(asked).toHaveLength(2);
    expect(new Set(asked)).toEqual(new Set([workflowIdFor('cr-fine'), workflowIdFor('cr-wedged')]));
    expect(r).toMatchObject({ workflowsProbed: 2, workflowsStuck: 1 });
    expect(failingLines()).toEqual([
      expect.objectContaining({
        changeRequestId: 'cr-wedged',
        crNumber: 12,
        workflowId: workflowIdFor('cr-wedged'),
        attempt: 5,
        reason: 'Nondeterminism error: activity type mismatch',
      }),
    ]);
    expect(lastWorkflowTaskSweep()?.stuck).toEqual([
      {
        changeRequestId: 'cr-wedged',
        crNumber: 12,
        attempt: 5,
        reason: 'Nondeterminism error: activity type mismatch',
      },
    ]);
  });

  it('a CR whose row reads failed while its workflow is open and wedged is asked too (CR-12)', async () => {
    const failed = { ...crRow('cr-failed', 15, 'failed'), updatedAt: new Date() };
    const longFailed = {
      ...crRow('cr-long-failed', 16, 'failed'),
      updatedAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
    };
    store.changeRequests.set('cr-failed', failed);
    store.changeRequests.set('cr-long-failed', longFailed);
    wedge('cr-failed', 41, 'Nondeterminism error');
    const health = vi.spyOn(getWorkflowEngine(), 'health');

    const r = await sweepInvariants();

    const asked = health.mock.calls.map(([id]) => id);
    expect(asked).toContain(workflowIdFor('cr-failed'));
    expect(asked).not.toContain(workflowIdFor('cr-long-failed'));
    // Its invariants are not swept — only its workflow is asked.
    expect(r.scanned).toBe(2);
    expect(failingLines()).toEqual([
      expect.objectContaining({ changeRequestId: 'cr-failed', attempt: 41 }),
    ]);
  });

  it('logs failing on EVERY sweep while it holds, the attempt as it climbs', async () => {
    wedge('cr-wedged', 2, null);
    await sweepInvariants();
    wedge('cr-wedged', 3, null);
    await sweepInvariants();
    await sweepInvariants();

    expect(failingLines().map((l) => l['attempt'])).toEqual([2, 3, 3]);
    expect(recoveredLines()).toEqual([]);
  });

  it('a first failed attempt is not stuck — the same condition as the rule', async () => {
    wedge('cr-wedged', 1, 'transient');
    const r = await sweepInvariants();
    expect(r.workflowsStuck).toBe(0);
    expect(failingLines()).toEqual([]);
  });

  it('logs workflow.task.recovered once when it clears, never again', async () => {
    wedge('cr-wedged', 4, null);
    await sweepInvariants();
    await sweepInvariants();
    unwedge('cr-wedged');
    await sweepInvariants();
    await sweepInvariants();
    await sweepInvariants();

    expect(failingLines()).toHaveLength(2);
    expect(recoveredLines()).toEqual([
      expect.objectContaining({
        changeRequestId: 'cr-wedged',
        lastAttempt: 4,
        cleared: 'replays',
      }),
    ]);
    expect(lastWorkflowTaskSweep()?.stuck).toEqual([]);
  });

  it('a CR no longer in flight (cancelled after the terminate) recovers once', async () => {
    wedge('cr-wedged', 4, null);
    await sweepInvariants();
    store.changeRequests.set('cr-wedged', crRow('cr-wedged', 12, 'cancelled'));
    await sweepInvariants();
    await sweepInvariants();

    expect(recoveredLines()).toEqual([
      expect.objectContaining({ changeRequestId: 'cr-wedged', cleared: 'not_in_flight' }),
    ]);
  });

  it('a probe that throws is logged and skipped; the sweep goes on', async () => {
    wedge('cr-wedged', 3, null);
    const health = vi.spyOn(getWorkflowEngine(), 'health');
    health.mockImplementationOnce(() => Promise.reject(new Error('unavailable')));

    const r = await sweepInvariants();
    expect(r.workflowsProbed).toBe(1);
  });

  it('the system status check reads the last sweep', async () => {
    const check = new WorkflowTaskSweepReadinessCheck({
      lastSweep: lastWorkflowTaskSweep,
      intervalMs: 60_000,
    });
    wedge('cr-wedged', 6, 'nondeterminism');
    await sweepInvariants();
    const stuck = await check.run();
    expect(stuck.passed).toBe(false);
    expect(stuck.detail).toContain('CR-12 (workflow task attempt 6: nondeterminism)');

    unwedge('cr-wedged');
    await sweepInvariants();
    expect((await check.run()).passed).toBe(true);
  });
});
