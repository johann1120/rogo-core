import { getCrStore } from '../../../../src/change-requests/core/ports/CrStore.port.js';
import { setCrFixtureStatus } from '../../../_helpers/cr-fixture-status.js';

// `recover_cr`'s operation on fakes (_plans/change-request-agent-interface.md 4.4): every branch —
// the prerequisites refused, the run moved (STALE), the cancel after a terminate, the restart into
// the next generation, the worker restart and its rate limit, and a repeat under the same execution
// id finding its outcome.

import { randomUUID } from 'node:crypto';
import { type CrStatus, roundPathKey } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inMemoryCrRecovery } from '../../../../src/change-requests/core/agent-interface/__fakes__/in-memory-cr-recovery.js';
import { hashDefinitions } from '../../../../src/change-requests/core/domain/definition-snapshot.js';
import { workflowIdFor } from '../../../../src/change-requests/core/domain/workflow-id.js';
import { getChangeRequestService } from '../../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type { RecoveryRequest } from '../../../../src/change-requests/core/ports/CrRecovery.port.js';
import { getRecordPlacement } from '../../../../src/change-requests/core/ports/RecordPlacement.port.js';
import { getRedoRequests } from '../../../../src/change-requests/core/ports/RedoRequests.port.js';
import { getWorkflowDefinitionService } from '../../../../src/change-requests/core/ports/WorkflowDefinitionService.port.js';
import { seedRun } from '../../../../src/change-requests/infrastructure/temporal/workflows/run-rounds.js';
import type { ActionAuditContext } from '../../../../src/shared/core/domain/action-audit.js';
import { person } from '../../../../src/shared/core/domain/actor.js';
import { seedFakeCrEvidence } from '../../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakeWorkerRestart } from '../../../../src/shared/core/ports/__fakes__/FakeWorkerRestart.js';
import { worktreeKey } from '../../../../src/shared/core/ports/__fakes__/store.js';
import { registerWorkerRestart } from '../../../../src/shared/core/ports/WorkerRestart.port.js';
import { placeFixtureAttempts } from '../../../_helpers/projected-cr-fixture.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  type TestHarness,
} from '../../../integration/_setup.js';

const RUN = 'run-a';
const OPERATOR = person('auth0|operator');

let h: TestHarness;
let restarts: FakeWorkerRestart;
let now: Date;

function recovery(everyMs?: number) {
  return inMemoryCrRecovery(h.store, {
    now: () => now,
    ...(everyMs === undefined ? {} : { workerRestartEveryMs: everyMs }),
  });
}

function act(executionId: string | null = randomUUID()): ActionAuditContext {
  return {
    tool: 'recover_cr',
    decision: 'approval',
    reason: 'The step waits for a worker.',
    requestedBy: 'system:ops-bot',
    approvedBy: 'auth0|operator',
    requestId: randomUUID(),
    executionId,
  };
}

// A running change request whose workflow is on `RUN`, with a branch and worktree.
async function running(): Promise<string> {
  const crs = getChangeRequestService();
  const created = await seedChangeRequest(h, { title: 'Stranded' });
  await crs.cutBranch(created.id);
  // A worktree with a commit on it: what a started change request has (a redo resets it).
  const worktree = h.store.worktrees.get(worktreeKey(created.repositoryId, created.id));
  if (worktree === undefined) throw new Error('missing worktree fixture');
  worktree.headSha = 'c'.repeat(40);
  await setCrFixtureStatus(h.store, created.id, 'design');
  h.store.workflowRuns = new Map([
    [
      workflowIdFor(created.id),
      { runId: RUN, status: 'running', generation: null, restartOf: null },
    ],
  ]);
  return created.id;
}

function cannotReplay(crId: string): void {
  h.store.stuckWorkflows = new Map([
    [workflowIdFor(crId), { attempt: 4, reason: 'nondeterminism' }],
  ]);
}

function notPickedUp(crId: string, waitedMs = 10 * 60_000): void {
  h.store.pendingActivities = new Map([
    [
      workflowIdFor(crId),
      {
        state: 'scheduled',
        scheduledAt: new Date(now.getTime() - waitedMs).toISOString(),
        attempt: 1,
        lastHeartbeatAt: null,
      },
    ],
  ]);
}

function cancelRequest(extra: Partial<RecoveryRequest> = {}): RecoveryRequest {
  return { cause: 'cannot_replay', action: 'cancel', expectedRunId: RUN, by: OPERATOR, ...extra };
}

function restartRequest(extra: Partial<RecoveryRequest> = {}): RecoveryRequest {
  return { cause: 'not_picked_up', expectedRunId: RUN, by: OPERATOR, ...extra };
}

function recoveryLines() {
  return h.audit.ofType('cr.recovery_requested').map((e) => e.payload);
}

function compatibilityStatus(crId: string, status: CrStatus): void {
  const cr = h.store.changeRequests.get(crId);
  if (cr === undefined) throw new Error('missing compatibility row');
  h.store.changeRequests.set(crId, { ...cr, status });
}

beforeEach(() => {
  h = buildTestApp();
  restarts = new FakeWorkerRestart();
  registerWorkerRestart(restarts);
  now = new Date();
});

afterEach(() => {
  resetAllPorts();
});

describe('check', () => {
  it.each([
    false,
    true,
  ])('uses only owned running records for not_picked_up (owned: %s)', async (owned) => {
    const crId = await running();
    notPickedUp(crId);
    const previous = [...h.store.activityRecords.values()].find(
      (record) => record.changeRequestId === crId,
    );
    const projection = h.store.crProjections.get(crId);
    if (previous === undefined || projection === undefined) throw new Error('missing fixture');
    const id = randomUUID();
    h.store.activityRecords.set(id, {
      ...previous,
      id,
      activityType: 'solution_architect',
      status: 'in_progress',
      completedAt: null,
    });
    if (owned) {
      const key = projection.state.position.crStepKey;
      const step =
        key === null ? undefined : new Map(Object.entries(projection.state.steps)).get(key);
      if (key === null || step === undefined) throw new Error('missing current step');
      // Placed in the current step's round, where its attempts are read (one-cr-store 8.4).
      step.cycle = Math.max(1, step.cycle);
      placeFixtureAttempts(h.store, projection.state, [
        { key, recordId: id, cycle: Math.max(1, projection.state.position.cycle) },
      ]);
    }
    expect((await recovery().check(crId)).cause).toBe(owned ? null : 'not_picked_up');
  });

  it.each([
    'draft',
    'completed',
  ] as const)('uses the active projection when the compatibility row says %s', async (status) => {
    const crId = await running();
    compatibilityStatus(crId, status);
    notPickedUp(crId);
    expect(await recovery().check(crId)).toMatchObject({
      cause: 'not_picked_up',
      prerequisites: { ok: true },
    });
    cannotReplay(crId);
    expect(await recovery().check(crId)).toMatchObject({
      cause: 'cannot_replay',
      prerequisites: { ok: true },
    });
  });

  it('uses the terminal projection when the compatibility row still says design', async () => {
    const crId = await running();
    await setCrFixtureStatus(h.store, crId, 'completed');
    compatibilityStatus(crId, 'design');
    cannotReplay(crId);
    expect(await recovery().check(crId)).toMatchObject({
      cause: null,
      prerequisites: { ok: false, reasons: ['It is completed: nothing runs any more.'] },
    });
  });

  it('requires a checkpoint instead of falling back to the compatibility row', async () => {
    const crId = await running();
    h.store.crProjections.delete(crId);
    cannotReplay(crId);
    await expect(recovery().check(crId)).rejects.toThrow('projection');
  });

  it('names the cause that holds and the run it holds in', async () => {
    const crId = await running();
    cannotReplay(crId);
    expect(await recovery().check(crId)).toEqual({
      changeRequestId: crId,
      cause: 'cannot_replay',
      runId: RUN,
      prerequisites: { ok: true, reasons: [] },
    });
  });

  it('a step waiting past the threshold is not_picked_up; under it, nothing', async () => {
    const crId = await running();
    notPickedUp(crId, 60_000);
    expect((await recovery().check(crId)).cause).toBeNull();
    notPickedUp(crId);
    expect((await recovery().check(crId)).cause).toBe('not_picked_up');
  });

  it('a draft or a terminal change request has nothing to recover', async () => {
    const crId = await running();
    await setCrFixtureStatus(h.store, crId, 'completed');
    const check = await recovery().check(crId);
    expect(check.prerequisites.ok).toBe(false);
    expect(check.cause).toBeNull();
  });
});

describe('cannot_replay', () => {
  it.each([
    'draft',
    'completed',
  ] as const)('recovers an active checkpoint despite a stale %s compatibility row', async (status) => {
    const crId = await running();
    compatibilityStatus(crId, status);
    cannotReplay(crId);
    expect(await recovery().recover(crId, cancelRequest())).toMatchObject({
      status: 'done',
      effects: { terminated: true, cancelled: true },
    });
    expect(h.store.terminatedWorkflows).toHaveLength(1);
  });

  it('refuses a terminal checkpoint despite an active compatibility row', async () => {
    const crId = await running();
    await setCrFixtureStatus(h.store, crId, 'completed');
    compatibilityStatus(crId, 'design');
    cannotReplay(crId);
    expect(await recovery().recover(crId, cancelRequest())).toMatchObject({
      status: 'refused',
      code: 'TERMINAL',
    });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
  });

  it('finishes a terminated cancellation whose compatibility row prematurely says cancelled', async () => {
    const crId = await running();
    const run = h.store.workflowRuns?.get(workflowIdFor(crId));
    if (run === undefined) throw new Error('missing fixture run');
    run.status = 'terminated';
    compatibilityStatus(crId, 'cancelled');
    const context = act();
    const request = cancelRequest({ audit: context });
    const effect = {
      cause: request.cause,
      expectedRunId: RUN,
      executionId: String(context.executionId),
    };
    expect(await recovery().effectOf(crId, effect)).toBe('not_done');
    expect(await recovery().recover(crId, request)).toMatchObject({
      status: 'done',
      effects: { terminated: false, cancelled: true },
    });
    expect(await recovery().effectOf(crId, effect)).toBe('done');
  });

  it('recognises projected cancellation completion despite a stale active row, without repeating effects', async () => {
    const crId = await running();
    cannotReplay(crId);
    const context = act();
    const request = cancelRequest({ audit: context });
    await recovery().recover(crId, request);
    compatibilityStatus(crId, 'design');
    expect(
      await recovery().effectOf(crId, {
        cause: request.cause,
        expectedRunId: RUN,
        executionId: String(context.executionId),
      }),
    ).toBe('done');
    expect(await recovery().recover(crId, request)).toMatchObject({
      status: 'reused',
      effects: { terminated: false },
    });
    expect(h.store.terminatedWorkflows).toHaveLength(1);
  });

  it('cancel: terminates the named run, cancels the change request, keeps its worktree for the grace', async () => {
    const crId = await running();
    cannotReplay(crId);
    const context = act();
    const outcome = await recovery().recover(crId, cancelRequest({ audit: context }));

    expect(outcome).toMatchObject({
      status: 'done',
      kind: 'terminate_and_cancel',
      runId: RUN,
      effects: { terminated: true, cancelled: true, worktreeRemoved: null },
    });
    const cr = await getChangeRequestService().findById(crId);
    expect(h.store.worktrees.has(worktreeKey(String(cr?.repositoryId), crId))).toBe(true);
    expect(h.store.terminatedWorkflows).toEqual([
      {
        workflowId: workflowIdFor(crId),
        runId: RUN,
        reason: expect.stringContaining(`execution ${String(context.executionId)}`),
      },
    ]);
    expect((await getChangeRequestService().findById(crId))?.status).toBe('cancelled');
    expect(h.store.publishedEvents.map((e) => e.type)).toContain('cr.workflow.cancelled');
    expect(recoveryLines()).toEqual([
      expect.objectContaining({
        kind: 'terminate_and_cancel',
        cause: 'cannot_replay',
        runId: RUN,
        result: 'done',
        refusal: null,
        agent: expect.objectContaining({ tool: 'recover_cr', outcome: 'done' }),
      }),
    ]);
  });

  it('a repeat after the effect finds it: reused, nothing terminated again', async () => {
    const crId = await running();
    cannotReplay(crId);
    const context = act();
    await recovery().recover(crId, cancelRequest({ audit: context }));
    const again = await recovery().recover(crId, cancelRequest({ audit: context }));

    expect(again).toMatchObject({ status: 'reused', effects: { terminated: false } });
    expect(h.store.terminatedWorkflows).toHaveLength(1);
    await expect(
      recovery().effectOf(crId, {
        cause: 'cannot_replay',
        expectedRunId: RUN,
        executionId: String(context.executionId),
      }),
    ).resolves.toBe('done');
  });

  it('a crash after the terminate and before the cancel: the repeat finishes the cancel', async () => {
    const crId = await running();
    cannotReplay(crId);
    const context = act();
    // The terminate landed, nothing after it.
    const run = h.store.workflowRuns?.get(workflowIdFor(crId));
    if (run !== undefined) run.status = 'terminated';
    await expect(
      recovery().effectOf(crId, {
        cause: 'cannot_replay',
        expectedRunId: RUN,
        executionId: String(context.executionId),
      }),
    ).resolves.toBe('not_done');

    const outcome = await recovery().recover(crId, cancelRequest({ audit: context }));
    expect(outcome).toMatchObject({
      status: 'done',
      effects: { terminated: false, cancelled: true },
    });
    expect((await getChangeRequestService().findById(crId))?.status).toBe('cancelled');
  });

  it('refuses when the workflow task does not fail now: NO_CAUSE, nothing done', async () => {
    const crId = await running();
    const outcome = await recovery().recover(crId, cancelRequest());
    expect(outcome).toMatchObject({ status: 'refused', code: 'NO_CAUSE' });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
    expect((await getChangeRequestService().findById(crId))?.status).toBe('design');
    expect(recoveryLines()).toEqual([
      expect.objectContaining({ result: 'refused', refusal: 'NO_CAUSE' }),
    ]);
  });

  it('refuses STALE when another run took the named run’s place', async () => {
    const crId = await running();
    cannotReplay(crId);
    h.store.workflowRuns?.set(workflowIdFor(crId), {
      runId: 'run-b',
      status: 'running',
      generation: null,
      restartOf: null,
    });
    const outcome = await recovery().recover(crId, cancelRequest());
    expect(outcome).toMatchObject({ status: 'refused', code: 'STALE', runId: 'run-b' });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
  });

  it('refuses STALE when the run closed by itself', async () => {
    const crId = await running();
    h.store.workflowRuns?.set(workflowIdFor(crId), {
      runId: RUN,
      status: 'completed',
      generation: null,
      restartOf: null,
    });
    const outcome = await recovery().recover(crId, cancelRequest());
    expect(outcome).toMatchObject({ status: 'refused', code: 'STALE' });
  });

  it('no action is refused before anything is done', async () => {
    const crId = await running();
    cannotReplay(crId);
    await expect(
      recovery().recover(crId, { cause: 'cannot_replay', expectedRunId: RUN, by: OPERATOR }),
    ).resolves.toMatchObject({ status: 'refused', code: 'ACTION_REQUIRED' });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
    expect((await getChangeRequestService().findById(crId))?.status).toBe('design');
  });

  it('a terminal or unknown change request, or a draft, is refused', async () => {
    const crId = await running();
    cannotReplay(crId);
    await setCrFixtureStatus(h.store, crId, 'failed');
    await expect(recovery().recover(crId, cancelRequest())).resolves.toMatchObject({
      code: 'TERMINAL',
    });
    await expect(recovery().recover('no-such-cr', cancelRequest())).resolves.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('not_picked_up', () => {
  it('records one worker restart request', async () => {
    const crId = await running();
    notPickedUp(crId);
    const context = act();
    const outcome = await recovery().recover(crId, restartRequest({ audit: context }));
    expect(outcome).toMatchObject({
      status: 'done',
      kind: 'restart_worker',
      effects: { workerRestartRequestedAt: now.toISOString() },
    });
    expect(restarts.requests).toEqual([
      {
        requestedAt: now.toISOString(),
        by: 'auth0|operator',
        reason: context.reason,
        executionId: context.executionId,
      },
    ]);
    expect(recoveryLines()).toEqual([
      expect.objectContaining({ kind: 'restart_worker', result: 'done' }),
    ]);
  });

  it('a repeat under the same execution id is that request again, whatever holds now', async () => {
    const crId = await running();
    notPickedUp(crId);
    const context = act();
    await recovery().recover(crId, restartRequest({ audit: context }));
    // The restart worked: the step is picked up.
    h.store.pendingActivities?.clear();
    const again = await recovery().recover(crId, restartRequest({ audit: context }));
    expect(again).toMatchObject({ status: 'reused' });
    expect(restarts.requests).toHaveLength(1);
    await expect(
      recovery().effectOf(crId, {
        cause: 'not_picked_up',
        expectedRunId: RUN,
        executionId: String(context.executionId),
      }),
    ).resolves.toBe('done');
  });

  it('at most one request per interval: another execution inside it is RATE_LIMITED', async () => {
    const crId = await running();
    notPickedUp(crId);
    await recovery(10 * 60_000).recover(crId, restartRequest({ audit: act() }));
    now = new Date(now.getTime() + 5 * 60_000);
    notPickedUp(crId);
    await expect(
      recovery(10 * 60_000).recover(crId, restartRequest({ audit: act() })),
    ).resolves.toMatchObject({ status: 'refused', code: 'RATE_LIMITED' });
    now = new Date(now.getTime() + 6 * 60_000);
    notPickedUp(crId);
    await expect(
      recovery(10 * 60_000).recover(crId, restartRequest({ audit: act() })),
    ).resolves.toMatchObject({ status: 'done' });
    expect(restarts.requests).toHaveLength(2);
  });

  it('refuses when no step waits for a worker, or the run moved', async () => {
    const crId = await running();
    await expect(recovery().recover(crId, restartRequest())).resolves.toMatchObject({
      code: 'NO_CAUSE',
    });
    notPickedUp(crId);
    await expect(
      recovery().recover(crId, restartRequest({ expectedRunId: 'run-old' })),
    ).resolves.toMatchObject({ code: 'STALE' });
    expect(restarts.requests).toEqual([]);
  });
});

// The definition a started change request froze, as `startChangeRequest` records it.
async function recordDefinition(crId: string): Promise<string> {
  const definitions = getWorkflowDefinitionService();
  const snapshot = {
    cr: await definitions.resolveDefault('cr'),
    phase: await definitions.resolveDefault('phase'),
  };
  const hash = hashDefinitions(snapshot);
  await getChangeRequestService().recordDefinition(crId, { ...snapshot, hash });
  return hash;
}

function restartRequestOf(extra: Partial<RecoveryRequest> = {}): RecoveryRequest {
  return cancelRequest({ action: 'restart', ...extra });
}

describe('cannot_replay, restart', () => {
  it.each([
    false,
    true,
  ])('uses the canonical stop release (%s) despite an opposite releasedAt compatibility value', async (passed) => {
    const crId = await running();
    await recordDefinition(crId);
    const cr = h.store.changeRequests.get(crId);
    const projection = h.store.crProjections.get(crId);
    if (cr === undefined || projection === undefined) throw new Error('missing fixture');
    const design = Object.entries(projection.state.steps).find(
      ([, step]) => step.activityType === 'detailed_design',
    );
    if (design === undefined) throw new Error('missing frozen design step');
    const selectedSource = {
      kind: 'person' as const,
      by: 'auth0|original-owner',
      selectedAt: now.toISOString(),
    };
    const storedStop = await getCrStore().read(crId);
    if (storedStop === null) throw new Error('missing stop document');
    await getCrStore().apply(
      crId,
      {
        generation: storedStop.generation,
        version: storedStop.version,
        opId: 'selected-stop-source',
      },
      { kind: 'stopSet', after: 'detailed_design', source: selectedSource },
    );
    const releaseId = `release:${crId}`;
    seedFakeCrEvidence(h.store, crId, {
      id: releaseId,
      generation: projection.generation,
      key: releaseId,
      kind: 'event',
      payload: { releasedAt: now.toISOString(), by: 'system:dispatcher' },
      createdAt: now.toISOString(),
    });
    projection.state.control.stop = {
      at: design[0],
      passed,
      epoch: 1,
      releaseRef: passed ? { kind: 'event', id: releaseId } : null,
    };
    h.store.changeRequests.set(crId, {
      ...cr,
      stopAfter: 'detailed_design',
      releasedAt: passed ? null : now,
      releasedBy: passed ? null : 'stale-claim',
    });
    cannotReplay(crId);
    const context = act();
    const request = restartRequestOf({ audit: context });
    expect(await recovery().recover(crId, request)).toMatchObject({
      status: 'done',
      effects: { restarted: { generation: 1 } },
    });
    const input = h.store.startedWorkflows.get(workflowIdFor(crId))?.input;
    expect(input?.stopAfter).toBe(passed ? undefined : 'detailed_design');
    expect(input?.stopSource).toEqual(passed ? undefined : selectedSource);
    expect((await getCrStore().read(crId))?.view.control?.stop.source).toEqual(selectedSource);
    // The input carries ids only; the run reads the progress recovery wrote (one-cr-store 8.3).
    expect(input).toMatchObject({ continues: true, generation: 1 });
    expect(input).not.toHaveProperty('seed');
    expect(h.store.crProjections.get(crId)?.state).toMatchObject({
      generation: 1,
      control: { stop: { passed, releaseRef: passed ? { kind: 'event', id: releaseId } : null } },
    });
    expect(h.store.crProjections.get(crId)?.state.control.stop.passed).toBe(passed);
    expect(await recovery().recover(crId, request)).toMatchObject({ status: 'reused' });
    expect(h.store.terminatedWorkflows).toHaveLength(1);
  });

  it('terminates the named run and starts the next generation from the first step', async () => {
    const crId = await running();
    const hash = await recordDefinition(crId);
    cannotReplay(crId);
    const context = act();
    const outcome = await recovery().recover(crId, restartRequestOf({ audit: context }));

    expect(outcome).toMatchObject({
      status: 'done',
      kind: 'terminate_and_restart',
      runId: RUN,
      effects: { terminated: true, cancelled: false, restarted: { generation: 1 } },
    });
    expect(h.store.terminatedWorkflows).toEqual([
      { workflowId: workflowIdFor(crId), runId: RUN, reason: expect.stringContaining('restart') },
    ]);
    // The new run: generation 1, naming the run it replaced, on the definition the CR froze.
    const started = h.store.startedWorkflows.get(workflowIdFor(crId));
    expect(started?.input).toMatchObject({
      changeRequestId: crId,
      generation: 1,
      restartOf: RUN,
      definitionHash: hash,
    });
    expect(h.store.workflowRuns?.get(workflowIdFor(crId))).toMatchObject({
      status: 'running',
      generation: 1,
      restartOf: RUN,
    });
    // The first step's redo, filed under the execution and prepared (applied).
    const redos = await getRedoRequests().list(crId);
    expect(redos).toHaveLength(1);
    expect(redos[0]?.appliedAt).not.toBeNull();
    expect((await getChangeRequestService().findById(crId))?.status).not.toBe('cancelled');
    expect(recoveryLines()).toEqual([
      expect.objectContaining({ kind: 'terminate_and_restart', result: 'done', runId: RUN }),
    ]);
    await expect(
      recovery().effectOf(crId, {
        cause: 'cannot_replay',
        action: 'restart',
        expectedRunId: RUN,
        executionId: String(context.executionId),
      }),
    ).resolves.toBe('done');
  });

  it('a start-over seeds the new run as the workflow first projects it: its run, no rounds', async () => {
    const crId = await running();
    await recordDefinition(crId);
    const projection = h.store.crProjections.get(crId);
    if (projection === undefined) throw new Error('missing fixture projection');
    // The old run's state: run 1, a round begun, a redo remembered.
    await getRecordPlacement().openRun({
      changeRequestId: crId,
      cause: { kind: 'start' },
      startedBy: 'test',
    });
    projection.state.run = 1;
    projection.state.rounds = { [roundPathKey({ stepId: 'design' })]: 2 };
    projection.state.roundRedos = {
      [roundPathKey({ stepId: 'design' })]: { requestId: randomUUID(), generation: 0 },
    };
    cannotReplay(crId);
    expect(await recovery().recover(crId, restartRequestOf({ audit: act() }))).toMatchObject({
      status: 'done',
    });
    const input = h.store.startedWorkflows.get(workflowIdFor(crId))?.input;
    if (input?.continues !== true) throw new Error('no continued run started');
    const run = input.run;
    expect(run).toBeGreaterThan(1);
    // The progress the run reads (one-cr-store 8.3) is the new run's shape already, so `seedRun`
    // changes nothing and the workflow's first checkpoint moves on from it.
    const stored = h.store.crProjections.get(crId)?.state;
    if (stored === undefined) throw new Error('no stored progress');
    expect(stored).toMatchObject({ generation: 1, run, rounds: {} });
    expect(stored.roundRedos).toBeUndefined();
    expect(seedRun(input, structuredClone(stored))).toEqual(stored);
  });

  it('a repeat finds the run it started: reused, nothing terminated or started again', async () => {
    const crId = await running();
    await recordDefinition(crId);
    cannotReplay(crId);
    const context = act();
    await recovery().recover(crId, restartRequestOf({ audit: context }));
    const again = await recovery().recover(crId, restartRequestOf({ audit: context }));

    expect(again).toMatchObject({ status: 'reused', kind: 'terminate_and_restart' });
    expect(h.store.terminatedWorkflows).toHaveLength(1);
    expect(await getRedoRequests().list(crId)).toHaveLength(1);
  });

  it('a crash after the terminate: the repeat restarts it', async () => {
    const crId = await running();
    await recordDefinition(crId);
    const run = h.store.workflowRuns?.get(workflowIdFor(crId));
    if (run !== undefined) run.status = 'terminated';
    const context = act();
    await expect(
      recovery().effectOf(crId, {
        cause: 'cannot_replay',
        action: 'restart',
        expectedRunId: RUN,
        executionId: String(context.executionId),
      }),
    ).resolves.toBe('not_done');

    const outcome = await recovery().recover(crId, restartRequestOf({ audit: context }));
    expect(outcome).toMatchObject({
      status: 'done',
      effects: { terminated: false, restarted: { generation: 1 } },
    });
  });

  it('a restarted run that cannot replay restarts into the generation after it', async () => {
    const crId = await running();
    await recordDefinition(crId);
    h.store.workflowRuns?.set(workflowIdFor(crId), {
      runId: 'run-g1',
      status: 'running',
      generation: 1,
      restartOf: RUN,
    });
    const projection = h.store.crProjections.get(crId);
    if (projection === undefined) throw new Error('missing generation 1 fixture');
    h.store.crProjections.set(crId, {
      ...projection,
      generation: 1,
      state: { ...projection.state, generation: 1 },
    });
    cannotReplay(crId);
    const outcome = await recovery().recover(crId, restartRequestOf({ expectedRunId: 'run-g1' }));
    expect(outcome).toMatchObject({ status: 'done', effects: { restarted: { generation: 2 } } });
    expect(h.store.startedWorkflows.get(workflowIdFor(crId))?.input).toMatchObject({
      generation: 2,
      restartOf: 'run-g1',
    });
  });

  // The restart is `redoFrom` from the first step (_plans/one-redo-always-available.md 3.1); the
  // cause stays recover_cr's precondition, checked before the redo terminates anything.
  it('the cause gone: NO_CAUSE, nothing terminated or started', async () => {
    const crId = await running();
    await recordDefinition(crId);
    await expect(recovery().recover(crId, restartRequestOf())).resolves.toMatchObject({
      status: 'refused',
      code: 'NO_CAUSE',
      kind: 'terminate_and_restart',
    });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
    expect(h.store.startedWorkflows.size).toBe(0);
  });

  it('its worktree gone: refused NO_WORKTREE as the redo is, before anything is terminated', async () => {
    const crId = await running();
    await recordDefinition(crId);
    cannotReplay(crId);
    const cr = h.store.changeRequests.get(crId);
    h.store.worktrees.delete(worktreeKey(String(cr?.repositoryId), crId));
    await expect(recovery().recover(crId, restartRequestOf())).resolves.toMatchObject({
      status: 'refused',
      code: 'NO_WORKTREE',
      kind: 'terminate_and_restart',
    });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
    expect(recoveryLines()).toEqual([
      expect.objectContaining({ kind: 'terminate_and_restart', refusal: 'NO_WORKTREE' }),
    ]);
  });

  it('no recorded definition: refused before anything is terminated', async () => {
    const crId = await running();
    h.store.crDefinitions.delete(crId);
    cannotReplay(crId);
    await expect(recovery().recover(crId, restartRequestOf())).resolves.toMatchObject({
      status: 'refused',
      code: 'NO_DEFINITION',
    });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
  });
});
