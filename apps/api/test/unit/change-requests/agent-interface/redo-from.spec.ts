// The one redo on fakes (_plans/one-redo-always-available.md, Phase 1): `redoFrom` takes a running,
// a parked, a `cannot_replay`, a failed and a cancelled change request again from a CR step in its
// next generation's run, every step before it kept; a repeat answers `reused` (by execution id and by
// the run's `restartOf`); a stale run id, an unfinished step before it, a completed change request
// and a gone worktree are refused; a running attempt that does not end refuses BUSY.

import { randomUUID } from 'node:crypto';
import type { CrProgressState } from '@rogo/api-schemas';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getConversations } from '../../../../src/agent-execution/core/ports/Conversations.port.js';
import { inMemoryCrRecovery } from '../../../../src/change-requests/core/agent-interface/__fakes__/in-memory-cr-recovery.js';
import { hashDefinitions } from '../../../../src/change-requests/core/domain/definition-snapshot.js';
import { workflowIdFor } from '../../../../src/change-requests/core/domain/workflow-id.js';
import { RedoPreviewChangedError } from '../../../../src/change-requests/core/pipeline/redo/errors.js';
import { redoRefusalOf } from '../../../../src/change-requests/core/pipeline/redo/refusal.js';
import type { FakeRestartCloser } from '../../../../src/change-requests/core/ports/__fakes__/FakeRestartCloser.js';
import { getChangeRequestService } from '../../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type { RedoFromRequest } from '../../../../src/change-requests/core/ports/CrRecovery.port.js';
import { getRecordPlacement } from '../../../../src/change-requests/core/ports/RecordPlacement.port.js';
import { getRedoRequests } from '../../../../src/change-requests/core/ports/RedoRequests.port.js';
import { getRestartCloser } from '../../../../src/change-requests/core/ports/RestartCloser.port.js';
import { getRunHistory } from '../../../../src/change-requests/core/ports/RunHistory.port.js';
import { getWorkflowDefinitionService } from '../../../../src/change-requests/core/ports/WorkflowDefinitionService.port.js';
import { AGENT_STEP_HEARTBEAT_TIMEOUT_MS } from '../../../../src/platform/core/domain/settings/workflow.js';
import type { ActionAuditContext } from '../../../../src/shared/core/domain/action-audit.js';
import { person } from '../../../../src/shared/core/domain/actor.js';
import { worktreeKey } from '../../../../src/shared/core/ports/__fakes__/store.js';
import { getGitService } from '../../../../src/shared/core/ports/GitService.port.js';
import { getWorkflowEngine } from '../../../../src/shared/core/ports/WorkflowEngine.port.js';
import { setProjectedControlFixture } from '../../../_helpers/cr-state-controls.js';
import { placeFixtureAttempts } from '../../../_helpers/projected-cr-fixture.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  type TestHarness,
} from '../../../integration/_setup.js';

const RUN = 'run-a';
const OPERATOR = person('auth0|operator');
// The default CR definition: 1 design triage, 2 solution architect, 3 its review, 4 detailed
// design, 5 its review, 6 release planner, 7 plan review, 8 the phases, …
const DETAILED_DESIGN = 'cr/default-cr-4';
const RELEASE_PLANNER = 'cr/default-cr-6';
const BEFORE_DETAILED_DESIGN = ['cr/default-cr-1', 'cr/default-cr-2', 'cr/default-cr-3'];

let h: TestHarness;
let now: Date;
let slept: number[];

// The wait for a running attempt never really sleeps: each sleep moves the clock on, and `onSleep`
// may end the attempt.
let onSleep: () => void;

function recovery() {
  return inMemoryCrRecovery(h.store, {
    now: () => now,
    attemptPollMs: 10_000,
    sleep: (ms) => {
      slept.push(ms);
      now = new Date(now.getTime() + ms);
      onSleep();
      return Promise.resolve();
    },
  });
}

function act(executionId: string = randomUUID()): ActionAuditContext {
  return {
    tool: 'redo_from_step',
    decision: 'approval',
    reason: 'Redo the detailed design.',
    requestedBy: 'system:ops-bot',
    approvedBy: 'auth0|operator',
    requestId: randomUUID(),
    executionId,
  };
}

function redoRequest(extra: Partial<RedoFromRequest> = {}): RedoFromRequest {
  return {
    stepKey: DETAILED_DESIGN,
    expectedRunId: RUN,
    instructions: '  Name the failure modes.  ',
    updateBase: false,
    previewToken: null,
    by: OPERATOR,
    ...extra,
  };
}

async function recordDefinition(crId: string): Promise<void> {
  const definitions = getWorkflowDefinitionService();
  const snapshot = {
    cr: await definitions.resolveDefault('cr'),
    phase: await definitions.resolveDefault('phase'),
  };
  await getChangeRequestService().recordDefinition(crId, {
    ...snapshot,
    hash: hashDefinitions(snapshot),
  });
}

type Kind = 'running' | 'parked' | 'cannot_replay' | 'failed' | 'cancelled' | 'completed';

const RUN_STATUS = new Map([
  ['failed', 'failed'],
  ['cancelled', 'cancelled'],
  ['completed', 'completed'],
] as const);
const CR_STATUS = new Map([
  ['parked', 'blocked'],
  ['failed', 'failed'],
  ['cancelled', 'cancelled'],
  ['completed', 'completed'],
] as const);

// A started change request with a branch and worktree, its workflow on `RUN`, on its release
// planner (step 6) with every step before it finished — or ended there.
async function crAt(kind: Kind): Promise<string> {
  const created = await seedChangeRequest(h, { title: `Redo ${kind}` });
  const cut = await getChangeRequestService().cutBranch(created.id);
  // A worktree with a commit on it: what a started change request has.
  const worktree = h.store.worktrees.get(worktreeKey(cut.repositoryId, created.id));
  if (worktree === undefined) throw new Error('missing worktree fixture');
  worktree.headSha = 'c'.repeat(40);
  await recordDefinition(created.id);
  setProjectedControlFixture(h.store, created.id, {
    status: CR_STATUS.get(kind as never) ?? 'planning',
    stepIndex: 6,
  });
  // Each step before it finished, with the record it finished with.
  const intake = [...h.store.activityRecords.values()].find(
    (record) => record.changeRequestId === created.id,
  );
  if (intake === undefined) throw new Error('missing record fixture');
  state(created.id, (s) => {
    for (const [key, step] of Object.entries(s.steps)) {
      if (step.stepIndex >= 6 || !key.startsWith('cr/')) continue;
      const id = randomUUID();
      h.store.activityRecords.set(id, {
        ...intake,
        id,
        activityType: step.activityType ?? 'design_review',
        status: 'success',
      });
      step.status = 'success';
      step.cycle = 1;
      // Its accepted attempt (one-cr-store 8.4: the progress names it, not a record list).
      if (step.kind === 'activity') step.deliveryRecordRef = { kind: 'activity_record', id };
    }
  });
  h.store.workflowRuns = new Map([
    [
      workflowIdFor(created.id),
      {
        runId: RUN,
        status: RUN_STATUS.get(kind as never) ?? 'running',
        generation: null,
        restartOf: null,
      },
    ],
  ]);
  if (kind === 'cannot_replay') {
    h.store.stuckWorkflows = new Map([
      [workflowIdFor(created.id), { attempt: 4, reason: 'nondeterminism' }],
    ]);
  }
  return created.id;
}

function state(crId: string, change?: (s: CrProgressState) => void): CrProgressState {
  const projection = h.store.crProjections.get(crId);
  if (projection === undefined) throw new Error('missing projection');
  change?.(projection.state);
  return projection.state;
}

// Temporal's view of the attempt before the terminate: a started pending activity whose last
// heartbeat was `heartbeatAgoMs` ago (null: it never heartbeated, scheduled that long ago).
function pendingAttempt(crId: string, heartbeatAgoMs: number | null = 5000): void {
  const at = new Date(now.getTime() - (heartbeatAgoMs ?? 5000)).toISOString();
  h.store.pendingActivities = new Map([
    [
      workflowIdFor(crId),
      {
        state: 'started',
        scheduledAt: at,
        attempt: 1,
        lastHeartbeatAt: heartbeatAgoMs === null ? null : at,
      },
    ],
  ]);
}

// A running attempt of the release planner its state owns: an `in_progress` record, last written
// `updatedAgoMs` ago.
function runningAttempt(crId: string, updatedAgoMs = 0): string {
  const id = randomUUID();
  const previous = [...h.store.activityRecords.values()].find(
    (record) => record.changeRequestId === crId,
  );
  if (previous === undefined) throw new Error('missing record fixture');
  h.store.activityRecords.set(id, {
    ...previous,
    id,
    activityType: 'release_planner',
    status: 'in_progress',
    completedAt: null,
    startedAt: new Date(now.getTime() - updatedAgoMs),
    updatedAt: new Date(now.getTime() - updatedAgoMs),
    lastProgressAt: null,
  });
  state(crId, (s) => {
    const step = new Map(Object.entries(s.steps)).get(RELEASE_PLANNER);
    if (step === undefined) return;
    step.cycle = Math.max(1, step.cycle);
    placeFixtureAttempts(h.store, s, [{ key: RELEASE_PLANNER, recordId: id, cycle: step.cycle }]);
  });
  return id;
}

// The run terminated before (by an earlier redo that answered BUSY): Temporal no longer sees it.
function terminated(crId: string): void {
  const run = h.store.workflowRuns?.get(workflowIdFor(crId));
  if (run !== undefined) run.status = 'terminated';
}

function recoveryLines() {
  return h.audit.ofType('cr.recovery_requested').map((e) => e.payload);
}

function redoLines() {
  return h.audit.ofType('cr.redo_requested').map((e) => e.payload);
}

function expectRedoneFromDetailedDesign(crId: string, kept: CrProgressState): void {
  const after = h.store.crProjections.get(crId);
  expect(after).toMatchObject({ generation: 1, seq: 0 });
  expect(after?.state.lifecycle).toEqual({ kind: 'active' });
  expect(after?.state.position.crStepKey).toBe(DETAILED_DESIGN);
  const steps = new Map(Object.entries(after?.state.steps ?? {}));
  const before = new Map(Object.entries(kept.steps));
  for (const key of BEFORE_DETAILED_DESIGN) {
    expect(steps.get(key), key).toEqual(before.get(key));
  }
  expect(steps.get(RELEASE_PLANNER)?.status).toBe('pending');
  expect(h.store.workflowRuns?.get(workflowIdFor(crId))).toMatchObject({
    status: 'running',
    generation: 1,
    restartOf: RUN,
  });
  expect(h.store.startedWorkflows.get(workflowIdFor(crId))?.input).toMatchObject({
    generation: 1,
    restartOf: RUN,
  });
}

beforeEach(() => {
  h = buildTestApp();
  now = new Date();
  slept = [];
  onSleep = () => {
    // Nothing ends by itself.
  };
});

afterEach(() => {
  resetAllPorts();
});

describe('redoFrom: any started change request, again from a CR step', () => {
  it.each([
    ['running', true],
    ['parked', true],
    ['cannot_replay', true],
    ['failed', false],
    ['cancelled', false],
  ] as const)('%s: redone from the detailed design, every step before it kept', async (kind, terminates) => {
    const crId = await crAt(kind);
    const kept = structuredClone(state(crId));
    const context = act();
    const outcome = await recovery().redoFrom(crId, redoRequest({ audit: context }));

    expect(outcome, JSON.stringify(outcome)).toMatchObject({
      status: 'done',
      kind: 'redo',
      runId: RUN,
      effects: { terminated: terminates, restarted: { generation: 1, redoRequestNumber: 1 } },
    });
    expect(h.store.terminatedWorkflows ?? []).toEqual(
      terminates
        ? [
            {
              workflowId: workflowIdFor(crId),
              runId: RUN,
              reason: expect.stringContaining(`redo from ${DETAILED_DESIGN}`),
            },
          ]
        : [],
    );
    expectRedoneFromDetailedDesign(crId, kept);
    const [row] = await getRedoRequests().list(crId);
    expect(row).toMatchObject({
      number: 1,
      stepIndex: 4,
      phaseId: null,
      instructions: 'Name the failure modes.',
      executionId: context.executionId,
    });
    expect(row?.appliedAt).not.toBeNull();
    expect(recoveryLines()).toEqual([
      expect.objectContaining({ kind: 'redo', cause: 'redo', runId: RUN, result: 'done' }),
    ]);
    expect(redoLines()).toEqual([
      expect.objectContaining({
        redoNumber: 1,
        stepIndex: 4,
        stepKey: 'default-cr-4--',
        updateBase: false,
        instructions: 'Name the failure modes.',
        instructionsChars: 'Name the failure modes.'.length,
        agent: expect.objectContaining({ tool: 'redo_from_step', outcome: 'done' }),
      }),
    ]);
  });

  it('the step the change request is on passes, its own step reset', async () => {
    const crId = await crAt('running');
    const outcome = await recovery().redoFrom(crId, redoRequest({ stepKey: RELEASE_PLANNER }));
    expect(outcome).toMatchObject({ status: 'done', kind: 'redo' });
    expect(h.store.crProjections.get(crId)?.state.position.crStepKey).toBe(RELEASE_PLANNER);
  });

  it('waits for the terminated run’s live attempt to end, then redoes', async () => {
    const crId = await crAt('running');
    const attempt = runningAttempt(crId);
    pendingAttempt(crId);
    onSleep = () => {
      const record = h.store.activityRecords.get(attempt);
      if (record !== undefined && slept.length === 2) record.status = 'failed';
    };
    const outcome = await recovery().redoFrom(crId, redoRequest());
    expect(outcome).toMatchObject({ status: 'done', kind: 'redo' });
    expect(slept).toEqual([10_000, 10_000]);
  });

  it('a live attempt that never heartbeated, scheduled inside the timeout, is waited for', async () => {
    const crId = await crAt('running');
    runningAttempt(crId);
    pendingAttempt(crId, null);
    expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({ code: 'BUSY' });
  });

  it('refuses BUSY when the live attempt does not end within the heartbeat timeout', async () => {
    const crId = await crAt('running');
    runningAttempt(crId);
    pendingAttempt(crId);
    const outcome = await recovery().redoFrom(crId, redoRequest());
    expect(outcome).toMatchObject({ status: 'refused', code: 'BUSY', kind: 'redo', runId: RUN });
    // The heartbeat timeout the change request froze (here the default), and no longer.
    expect(slept.reduce((sum, ms) => sum + ms, 0)).toBe(AGENT_STEP_HEARTBEAT_TIMEOUT_MS.default);
    // Terminated, and nothing reset under the attempt.
    expect(h.store.terminatedWorkflows).toHaveLength(1);
    expect(await getRedoRequests().list(crId)).toEqual([]);
    expect(h.store.crProjections.get(crId)?.generation).toBe(0);
    expect(recoveryLines()).toEqual([
      expect.objectContaining({ kind: 'redo', result: 'refused', refusal: 'BUSY' }),
    ]);
    expect(redoLines()).toEqual([]);
  });

  // A worker that died (a deploy) leaves its record `in_progress`; nothing will ever end it.
  it('a dead attempt — no started pending activity — is not waited for', async () => {
    const crId = await crAt('running');
    runningAttempt(crId);
    expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({ status: 'done' });
    expect(slept).toEqual([]);
  });

  it('a dead attempt — its last heartbeat past the timeout — is not waited for', async () => {
    const crId = await crAt('running');
    runningAttempt(crId);
    pendingAttempt(crId, AGENT_STEP_HEARTBEAT_TIMEOUT_MS.default + 1);
    expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({ status: 'done' });
    expect(slept).toEqual([]);
  });

  it('a dead attempt — never heartbeated, scheduled past the timeout — is not waited for', async () => {
    const crId = await crAt('running');
    runningAttempt(crId);
    pendingAttempt(crId, null);
    const pending = h.store.pendingActivities?.get(workflowIdFor(crId));
    if (pending !== undefined)
      pending.scheduledAt = new Date(
        now.getTime() - AGENT_STEP_HEARTBEAT_TIMEOUT_MS.default - 1,
      ).toISOString();
    expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({ status: 'done' });
    expect(slept).toEqual([]);
  });

  it('asked again after BUSY: the run already terminated, the attempt ended, it redoes', async () => {
    const crId = await crAt('running');
    const attempt = runningAttempt(crId);
    pendingAttempt(crId);
    expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({ code: 'BUSY' });
    const record = h.store.activityRecords.get(attempt);
    if (record !== undefined) record.status = 'failed';
    slept = [];
    const outcome = await recovery().redoFrom(crId, redoRequest());
    expect(outcome).toMatchObject({ status: 'done', effects: { terminated: false } });
    expect(h.store.terminatedWorkflows).toHaveLength(1);
    expect(slept).toEqual([]);
  });

  describe('the run already terminated (no Temporal view of the attempt)', () => {
    it('a record written inside the heartbeat timeout is waited for', async () => {
      const crId = await crAt('running');
      const attempt = runningAttempt(crId, 1000);
      terminated(crId);
      onSleep = () => {
        const record = h.store.activityRecords.get(attempt);
        if (record !== undefined) record.status = 'failed';
      };
      const outcome = await recovery().redoFrom(crId, redoRequest());
      expect(outcome).toMatchObject({ status: 'done', effects: { terminated: false } });
      expect(slept).toEqual([10_000]);
      expect(h.store.terminatedWorkflows ?? []).toEqual([]);
    });

    it('a record not written since past the heartbeat timeout counts as dead', async () => {
      const crId = await crAt('running');
      runningAttempt(crId, AGENT_STEP_HEARTBEAT_TIMEOUT_MS.default + 1);
      terminated(crId);
      expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({ status: 'done' });
      expect(slept).toEqual([]);
    });

    it('a record that stops being written is dead once the timeout passes: no BUSY', async () => {
      const crId = await crAt('running');
      runningAttempt(crId, 30_000);
      terminated(crId);
      expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({ status: 'done' });
      // 90 s timeout − 30 s since its last write: dead after the 70 s mark.
      expect(slept.reduce((sum, ms) => sum + ms, 0)).toBe(70_000);
    });
  });

  it('an in_progress record its state does not own is not waited for', async () => {
    const crId = await crAt('running');
    const attempt = runningAttempt(crId);
    pendingAttempt(crId);
    // Not placed in the planner's round: its state names no such attempt (one-cr-store 8.4).
    h.store.attemptPlacements.delete(attempt);
    expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({ status: 'done' });
    expect(slept).toEqual([]);
  });
});

describe('redoFrom: a repeat', () => {
  it('under the same execution id: reused, nothing terminated, filed or started again', async () => {
    const crId = await crAt('running');
    const context = act();
    await recovery().redoFrom(crId, redoRequest({ audit: context }));
    const started = h.store.startedWorkflows.get(workflowIdFor(crId));
    const again = await recovery().redoFrom(crId, redoRequest({ audit: context }));

    expect(again).toMatchObject({
      status: 'reused',
      kind: 'redo',
      runId: RUN,
      effects: { restarted: { generation: 1, redoRequestNumber: 1 } },
    });
    expect(h.store.terminatedWorkflows).toHaveLength(1);
    expect(await getRedoRequests().list(crId)).toHaveLength(1);
    expect(h.store.startedWorkflows.get(workflowIdFor(crId))).toBe(started);
    expect(recoveryLines().map((line) => line.result)).toEqual(['done', 'reused']);
    expect(redoLines()).toHaveLength(1);
  });

  it('on the run it named, already replaced by its restart: reused', async () => {
    const crId = await crAt('running');
    await recovery().redoFrom(crId, redoRequest());
    const again = await recovery().redoFrom(crId, redoRequest());
    expect(again).toMatchObject({ status: 'reused', kind: 'redo' });
    expect(h.store.terminatedWorkflows).toHaveLength(1);
    expect(await getRedoRequests().list(crId)).toHaveLength(1);
  });

  it('an execution that filed a redo of another change request is refused', async () => {
    const first = await crAt('failed');
    const context = act();
    await recovery().redoFrom(first, redoRequest({ audit: context }));
    const second = await crAt('failed');
    expect(await recovery().redoFrom(second, redoRequest({ audit: context }))).toMatchObject({
      status: 'refused',
      code: 'STALE',
    });
  });
});

describe('redoFrom: refused only when nothing can run or a step before it did not finish', () => {
  it('a run id that is not the current run: STALE, nothing done', async () => {
    const crId = await crAt('running');
    const outcome = await recovery().redoFrom(crId, redoRequest({ expectedRunId: 'run-old' }));
    expect(outcome).toMatchObject({ status: 'refused', code: 'STALE', runId: RUN });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
  });

  it('a step before it not finished: PREDECESSOR_NOT_FINISHED, nothing done', async () => {
    const crId = await crAt('running');
    state(crId, (s) => {
      const step = new Map(Object.entries(s.steps)).get('cr/default-cr-2');
      if (step !== undefined) step.status = 'failed';
    });
    const outcome = await recovery().redoFrom(crId, redoRequest());
    expect(outcome).toMatchObject({ status: 'refused', code: 'PREDECESSOR_NOT_FINISHED' });
    expect(outcome.status === 'refused' && outcome.says).toContain('cr/default-cr-2');
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
  });

  it('a skipped step before it counts as finished', async () => {
    const crId = await crAt('running');
    state(crId, (s) => {
      const step = new Map(Object.entries(s.steps)).get('cr/default-cr-1');
      if (step !== undefined) step.status = 'skipped';
    });
    expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({ status: 'done' });
  });

  it('a step after the one it is on: its step before did not finish', async () => {
    const crId = await crAt('running');
    const outcome = await recovery().redoFrom(crId, redoRequest({ stepKey: 'cr/default-cr-7' }));
    expect(outcome).toMatchObject({ status: 'refused', code: 'PREDECESSOR_NOT_FINISHED' });
  });

  it('a completed change request: COMPLETED', async () => {
    const crId = await crAt('completed');
    expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({
      status: 'refused',
      code: 'COMPLETED',
    });
    expect(h.store.startedWorkflows.size).toBe(0);
  });

  it('its worktree gone: NO_WORKTREE, nothing done', async () => {
    const crId = await crAt('cancelled');
    const cr = await getChangeRequestService().findById(crId);
    h.store.worktrees.delete(worktreeKey(String(cr?.repositoryId), crId));
    expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({
      status: 'refused',
      code: 'NO_WORKTREE',
    });
    expect(h.store.crProjections.get(crId)?.state.lifecycle.kind).toBe('terminal');
  });

  it('no frozen definition: NO_DEFINITION', async () => {
    const crId = await crAt('running');
    h.store.crDefinitions.delete(crId);
    expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({
      status: 'refused',
      code: 'NO_DEFINITION',
    });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
  });

  it('no state record: NOT_STARTED', async () => {
    const crId = await crAt('running');
    h.store.crProjections.delete(crId);
    expect(await recovery().redoFrom(crId, redoRequest())).toMatchObject({
      status: 'refused',
      code: 'NOT_STARTED',
    });
  });

  it.each([
    'cr/no-such-step',
    'phase:p1/default-phase-1',
  ])('a step it does not have (%s): NO_SUCH_STEP', async (stepKey) => {
    const crId = await crAt('running');
    expect(await recovery().redoFrom(crId, redoRequest({ stepKey }))).toMatchObject({
      status: 'refused',
      code: 'NO_SUCH_STEP',
    });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
  });

  it('a preview that changed: RedoPreviewChangedError before anything is terminated', async () => {
    const crId = await crAt('running');
    await expect(
      recovery().redoFrom(crId, redoRequest({ previewToken: 'stale-token' })),
    ).rejects.toBeInstanceOf(RedoPreviewChangedError);
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
  });
});

// Restart is the one redo from the first step (_plans/one-redo-always-available.md 3.1): a failed
// or cancelled change request, nothing to terminate; and the refusal `redoFrom` answers before it
// acts is `redoRefusalOf`'s, the decision the preview and the tools' call-time checks share.
const FIRST_STEP = 'cr/default-cr-1';

describe('Restart: redoFrom the first step', () => {
  it.each([
    'failed',
    'cancelled',
  ] as const)('%s: from its first step in generation 1, nothing terminated, every step run again', async (kind) => {
    const crId = await crAt(kind);
    const outcome = await recovery().redoFrom(
      crId,
      redoRequest({ stepKey: FIRST_STEP, instructions: null, audit: act() }),
    );

    expect(outcome, JSON.stringify(outcome)).toMatchObject({
      status: 'done',
      kind: 'redo',
      runId: RUN,
      effects: { terminated: false, restarted: { generation: 1, redoRequestNumber: 1 } },
    });
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
    const after = h.store.crProjections.get(crId)?.state;
    expect(after?.position.crStepKey).toBe(FIRST_STEP);
    expect(new Map(Object.entries(after?.steps ?? {})).get(DETAILED_DESIGN)?.status).toBe(
      'pending',
    );
    expect(h.store.workflowRuns?.get(workflowIdFor(crId))).toMatchObject({
      status: 'running',
      generation: 1,
      restartOf: RUN,
    });
    expect(recoveryLines()).toEqual([
      expect.objectContaining({ kind: 'redo', cause: 'redo', result: 'done' }),
    ]);
  });

  // activity-data-model Phase 6: Restart closes the earlier runs and keeps them.
  it('closes every earlier run once it started over: before its request, the intake’s documents carried, open run chats closed first', async () => {
    const crId = await crAt('failed');
    const closer = getRestartCloser() as FakeRestartCloser;
    closer.open.set(crId, ['run-chat-1']);
    closer.conversationIds = ['run-chat-1', 'run-copy-1'];
    const closed = vi.spyOn(getConversations(), 'close').mockResolvedValue();
    const outcome = await recovery().redoFrom(
      crId,
      redoRequest({ stepKey: FIRST_STEP, instructions: null, audit: act() }),
    );

    expect(outcome).toMatchObject({ status: 'done' });
    const [request] = await getRedoRequests().list(crId);
    expect(closer.closes).toEqual([
      { changeRequestId: crId, before: request?.requestedAt, keepPaths: expect.any(Array) },
    ]);
    expect(closed).toHaveBeenCalledWith('run-chat-1', null);
    // Done before the new run started: it makes nothing the close could take.
    expect(h.store.startedWorkflows.size).toBe(1);
  });

  it('a redo from a later step closes no run', async () => {
    const crId = await crAt('failed');
    await recovery().redoFrom(crId, redoRequest({ audit: act() }));
    expect((getRestartCloser() as FakeRestartCloser).closes).toEqual([]);
  });

  it.each([
    ['completed', FIRST_STEP, 'COMPLETED'],
    ['worktree gone', FIRST_STEP, 'NO_WORKTREE'],
    ['no definition', FIRST_STEP, 'NO_DEFINITION'],
    ['no such step', 'cr/no-such-step', 'NO_SUCH_STEP'],
    ['a step after an unfinished one', 'cr/default-cr-7', 'PREDECESSOR_NOT_FINISHED'],
  ] as const)('%s: refused %s as redoRefusalOf decides it, nothing done', async (what, stepKey, code) => {
    const crId = await crAt(what === 'completed' ? 'completed' : 'failed');
    const cr = await getChangeRequestService().findById(crId);
    if (cr === null) throw new Error('missing CR fixture');
    if (what === 'worktree gone') h.store.worktrees.delete(worktreeKey(cr.repositoryId, crId));
    if (what === 'no definition') h.store.crDefinitions.delete(crId);
    const definition = await getChangeRequestService().readDefinition(crId);

    expect(await redoRefusalOf(cr, state(crId), definition, stepKey)).toMatchObject({ code });
    expect(await recovery().redoFrom(crId, redoRequest({ stepKey }))).toMatchObject({
      status: 'refused',
      code,
    });
    expect(h.store.startedWorkflows.size).toBe(0);
  });
});

// A redo on today's definition (`currentDefinition`): the change request froze an older CR table.
// Every read of a change request checks its row's definition hash against its state's, so the
// request is filed on the frozen one and today's is recorded only right before the seed takes its
// hash — prod's CR-12 was left with the two apart when the record came first.
async function crOnOldTable(): Promise<{ crId: string; was: string }> {
  const crId = await crAt('parked');
  const recorded = await getChangeRequestService().readDefinition(crId);
  if (recorded === null) throw new Error('missing definition fixture');
  const old = {
    cr: { ...recorded.cr, version: recorded.cr.version - 1 },
    phase: recorded.phase,
  };
  const was = hashDefinitions(old);
  await getChangeRequestService().recordDefinition(crId, { ...old, hash: was });
  state(crId, (s) => {
    s.definitionHash = was;
  });
  return { crId, was };
}

// A change request on its release planner whose finished steps each left an attempt placed in the
// current run, filed under its step key, with a transcript file and a turn.
async function withWork(kind: Kind): Promise<{ crId: string; byStep: Map<string, string> }> {
  const crId = await crAt(kind);
  const byStep = new Map<string, string>();
  const s = state(crId);
  for (const [key, step] of Object.entries(s.steps)) {
    const id = step.deliveryRecordRef?.id;
    const record = id === undefined ? undefined : h.store.activityRecords.get(id);
    if (id === undefined || record === undefined) continue;
    const stepId = key.slice('cr/'.length);
    record.inputData = { stepKey: `${stepId}--${record.activityType}/cycle-1` };
    byStep.set(key, id);
  }
  placeFixtureAttempts(
    h.store,
    s,
    [...byStep].map(([key, recordId]) => ({ key, recordId, cycle: 1 })),
  );
  for (const [key, id] of byStep) {
    const record = h.store.activityRecords.get(id);
    const runId = h.store.attemptPlacements.get(id)?.runId;
    if (record !== undefined && runId !== undefined) record.runId = runId;
    h.store.crTranscripts.push({
      id: randomUUID(),
      crId,
      activityRecordId: id,
      agentSessionId: randomUUID(),
      harness: 'claude_code',
      kind: 'transcript',
      state: 'copied',
      sourcePath: `/sessions/${id}.jsonl`,
      relativePath: `${id}.jsonl`,
      pathIndex: 0,
      bytes: 1,
      digest: null,
      copiedAt: now,
    });
    await h.agentTraces.recordTurns({
      activityRecordId: id,
      changeRequestId: crId,
      agentSessionId: randomUUID(),
      correlationId: null,
      turns: [
        {
          index: 0,
          text: `turn of ${key}`,
          textBytes: 8,
          toolCalls: [],
          flags: [],
          startedAt: now.toISOString(),
          endedAt: now.toISOString(),
        },
      ],
    });
  }
  return { crId, byStep };
}

async function workOf(crId: string, byStep: ReadonlyMap<string, string>) {
  const left: Record<string, { record: boolean; transcript: boolean; turns: string[] }> = {};
  for (const [key, id] of byStep) {
    Reflect.set(left, key, {
      record: h.store.activityRecords.has(id),
      transcript: h.store.crTranscripts.some(
        (row) => row.crId === crId && row.activityRecordId === id,
      ),
      turns: (await h.agentTraces.listTurnsForActivity(id)).map((turn) => turn.text ?? ''),
    });
  }
  return left;
}

const KEPT = (key: string) => ({ record: true, transcript: true, turns: [`turn of ${key}`] });
const GONE = { record: false, transcript: false, turns: [] };

describe('redoFrom: what a redo deletes and a restart keeps', () => {
  it.each([
    'running',
    'failed',
  ] as const)('%s: a redo inside the run deletes the attempts from its step on, with their transcripts and turns, and keeps the earlier ones', async (kind) => {
    const other = await withWork('running');
    const otherRun = h.store.workflowRuns?.get(workflowIdFor(other.crId));
    const { crId, byStep } = await withWork(kind);
    if (otherRun !== undefined) h.store.workflowRuns?.set(workflowIdFor(other.crId), otherRun);
    const outcome = await recovery().redoFrom(crId, redoRequest({ audit: act() }));
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' });

    const left = await workOf(crId, byStep);
    const before = BEFORE_DETAILED_DESIGN.filter((key) => byStep.has(key));
    expect(before.length).toBeGreaterThan(0);
    for (const key of before) expect(Reflect.get(left, key), key).toEqual(KEPT(key));
    expect(Reflect.get(left, DETAILED_DESIGN)).toEqual(GONE);
    const steps = new Map(Object.entries(state(crId).steps));
    for (const key of before)
      expect(steps.get(key)?.deliveryRecordRef?.id, key).toBe(byStep.get(key));
    expect(steps.get(DETAILED_DESIGN)).toMatchObject({ status: 'pending', cycle: 0 });
    expect(steps.get(DETAILED_DESIGN)?.deliveryRecordRef).toBeUndefined();
    const elsewhere = await workOf(other.crId, other.byStep);
    for (const key of other.byStep.keys())
      expect(Reflect.get(elsewhere, key), key).toEqual(KEPT(key));
  });

  it('the intake attempt, which sits outside runs, survives a redo and a restart', async () => {
    const { crId, byStep } = await withWork('failed');
    const placed = new Set(byStep.values());
    const intake = [...h.store.activityRecords.values()].find(
      (record) => record.changeRequestId === crId && !placed.has(record.id),
    );
    expect(intake).toBeDefined();
    await recovery().redoFrom(crId, redoRequest({ audit: act() }));
    expect(h.store.activityRecords.has(intake?.id ?? '')).toBe(true);
  });

  it.each([
    ['Restart (a redo from the first step)', 'redo'],
    ['recover_cr’s restart', 'terminate_and_restart'],
  ] as const)('%s keeps the earlier run’s attempts, transcripts and turns, and the new run holds none of them', async (_name, how) => {
    const { crId, byStep } = await withWork(how === 'redo' ? 'failed' : 'cannot_replay');
    const earlierRun = (await getRunHistory().currentRun(crId))?.id;
    const outcome =
      how === 'redo'
        ? await recovery().redoFrom(
            crId,
            redoRequest({ stepKey: FIRST_STEP, instructions: null, audit: act() }),
          )
        : await recovery().recover(crId, {
            cause: 'cannot_replay',
            action: 'restart',
            expectedRunId: RUN,
            by: OPERATOR,
          });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' });

    const left = await workOf(crId, byStep);
    for (const key of byStep.keys()) expect(Reflect.get(left, key), key).toEqual(KEPT(key));
    const current = await getRunHistory().currentRun(crId);
    expect(current?.number).toBe(2);
    expect(current?.id).not.toBe(earlierRun);
    for (const id of byStep.values())
      expect(h.store.attemptPlacements.get(id)?.runId, id).toBe(earlierRun);
    const earlier = h.store.crDocuments.get(crId)?.view.runs?.find((run) => run.id === earlierRun);
    expect(earlier?.steps.length).toBeGreaterThan(0);
    for (const step of Object.values(state(crId).steps)) {
      expect(step).toMatchObject({ status: 'pending', cycle: 0 });
      expect(step.deliveryRecordRef).toBeUndefined();
    }
    expect(state(crId).rounds ?? {}).toEqual({});
  });

  it.each([
    ['in one go', false],
    ['after a crash between the seed reservation and the redo stamp', true],
  ] as const)('a step today’s definition dropped loses its attempts %s', async (_name, crash) => {
    const { crId, byStep } = await withWork('failed');
    const dropped = randomUUID();
    const kept = h.store.activityRecords.get(byStep.get('cr/default-cr-1') ?? '');
    if (kept === undefined) throw new Error('missing kept record');
    h.store.activityRecords.set(dropped, {
      ...kept,
      id: dropped,
      inputData: { stepKey: 'obsolete--design_triage/cycle-1' },
    });
    state(crId, (s) => {
      s.steps['cr/obsolete'] = {
        stepIndex: 99,
        kind: 'activity',
        statusOnEntry: 'design',
        activityType: 'design_triage',
        status: 'success',
        cycle: 1,
        deliveryRecordRef: { kind: 'activity_record', id: dropped },
      };
      placeFixtureAttempts(h.store, s, [{ key: 'cr/obsolete', recordId: dropped, cycle: 1 }]);
    });
    expect(h.store.attemptPlacements.get(dropped)?.roundId).toBeDefined();
    const asked = redoRequest({ currentDefinition: true, audit: act() });
    if (crash) {
      vi.spyOn(getRedoRequests(), 'stamp').mockRejectedValueOnce(new Error('the api went away'));
      await expect(recovery().redoFrom(crId, asked)).rejects.toThrow('the api went away');
      expect(h.store.activityRecords.has(dropped)).toBe(true);
      expect(state(crId).steps['cr/obsolete']).toBeUndefined();
    }
    const outcome = await recovery().redoFrom(crId, asked);
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' });

    expect(h.store.activityRecords.has(dropped)).toBe(false);
    expect(state(crId).steps['cr/obsolete']).toBeUndefined();
    const left = await workOf(crId, byStep);
    for (const key of BEFORE_DETAILED_DESIGN.filter((one) => byStep.has(one)))
      expect(Reflect.get(left, key), key).toEqual(KEPT(key));
  });

  it('a refused redo deletes nothing', async () => {
    const { crId, byStep } = await withWork('completed');
    const outcome = await recovery().redoFrom(crId, redoRequest({ audit: act() }));
    expect(outcome).toMatchObject({ status: 'refused', code: 'COMPLETED' });
    const left = await workOf(crId, byStep);
    for (const key of byStep.keys()) expect(Reflect.get(left, key), key).toEqual(KEPT(key));
  });

  it('a repeated redo deletes nothing more: an attempt of the replacement run survives', async () => {
    const { crId, byStep } = await withWork('failed');
    const asked = redoRequest({ audit: act() });
    await recovery().redoFrom(crId, asked);
    const fresh = randomUUID();
    const kept = h.store.activityRecords.get(byStep.get('cr/default-cr-1') ?? '');
    if (kept === undefined) throw new Error('missing kept record');
    h.store.activityRecords.set(fresh, {
      ...kept,
      id: fresh,
      activityType: 'detailed_design',
      inputData: { stepKey: 'default-cr-4--detailed_design/cycle-1' },
    });
    expect(await recovery().redoFrom(crId, asked)).toMatchObject({ status: 'reused' });
    expect(h.store.activityRecords.has(fresh)).toBe(true);
    const left = await workOf(crId, byStep);
    for (const key of BEFORE_DETAILED_DESIGN.filter((one) => byStep.has(one)))
      expect(Reflect.get(left, key), key).toEqual(KEPT(key));
  });
});

describe('redoFrom on today’s definition', () => {
  it.each([
    FIRST_STEP,
    DETAILED_DESIGN,
  ])('rebuilds reused ids and drops obsolete steps from %s', async (stepKey) => {
    const { crId } = await crOnOldTable();
    state(crId, (s) => {
      const old = {
        stepIndex: 8,
        kind: 'child_workflow',
        statusOnEntry: 'implementation',
        activityType: null,
        status: 'pending',
        cycle: 0,
      } as const;
      s.steps['cr/default-cr-8'] = old;
      s.steps['cr/obsolete'] = { ...old, stepIndex: 99, kind: 'activity' };
    });
    const result = await recovery().redoFrom(
      crId,
      redoRequest({ stepKey, currentDefinition: true, audit: act() }),
    );
    expect(result).toMatchObject({ status: 'done' });
    const { steps } = state(crId);
    expect(steps['cr/default-cr-8']).toMatchObject({
      kind: 'gate_cycle',
      statusOnEntry: 'plan_review',
      status: 'pending',
      cycle: 0,
    });
    expect(steps['cr/obsolete']).toBeUndefined();
    expect(new Map(Object.entries(steps)).get(FIRST_STEP)?.status).toBe(
      stepKey === FIRST_STEP ? 'pending' : 'success',
    );
  });

  it('starts the next run on today’s table, its row and its state on one hash', async () => {
    const { crId, was } = await crOnOldTable();
    const service = getChangeRequestService();
    // Recorded only once the request is filed: the filing read both while they still agreed.
    const filedWhenRecorded: number[] = [];
    const record = service.recordDefinition.bind(service);
    vi.spyOn(service, 'recordDefinition').mockImplementation(async (id, definition) => {
      filedWhenRecorded.push((await getRedoRequests().list(id)).length);
      await record(id, definition);
    });

    const outcome = await recovery().redoFrom(
      crId,
      redoRequest({ stepKey: RELEASE_PLANNER, currentDefinition: true, audit: act() }),
    );

    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done', kind: 'redo' });
    const now = await service.readDefinition(crId);
    expect(now?.hash).not.toBe(was);
    expect(h.store.crProjections.get(crId)?.state.definitionHash).toBe(now?.hash);
    expect(h.store.startedWorkflows.get(workflowIdFor(crId))?.input).toMatchObject({
      definitionHash: now?.hash,
    });
    expect(filedWhenRecorded).toEqual([1]);
  });

  it('without it the frozen table is kept', async () => {
    const { crId, was } = await crOnOldTable();
    const outcome = await recovery().redoFrom(
      crId,
      redoRequest({ stepKey: RELEASE_PLANNER, audit: act() }),
    );

    expect(outcome).toMatchObject({ status: 'done' });
    expect((await getChangeRequestService().readDefinition(crId))?.hash).toBe(was);
    expect(h.store.crProjections.get(crId)?.state.definitionHash).toBe(was);
  });
});

// A CR-level redo at or before the phases step supersedes the phases as the workflow's own redo does
// (`applyRedoEffects`), before the git preparation — so an update from the base that conflicts and
// stops that preparation never leaves the new run a phase still `completed` (it would fail its
// first phase transition, completed → in_progress, before the conflict could park it).
describe('redoFrom: phases, whatever stops the git preparation', () => {
  const PHASE = 'phase-redo-1';

  async function implementedCr(): Promise<string> {
    const crId = await crAt('parked');
    const definition = await getChangeRequestService().readDefinition(crId);
    if (definition === null) throw new Error('missing definition');
    h.store.implementationPhases.set(PHASE, {
      id: PHASE,
      changeRequestId: crId,
      phaseNumber: 1,
      phaseName: 'P1',
      status: 'completed',
      description: null,
      commitSha: 'd'.repeat(40),
    });
    state(crId, (s) => {
      s.phases = [{ id: PHASE, number: 1, name: 'P1', description: null, status: 'completed' }];
      for (const row of definition.phase.steps) {
        s.steps[`phase:${PHASE}/${row.id}`] = {
          stepIndex: row.stepIndex,
          kind: row.kind,
          activityType: row.kind === 'activity' ? row.activityType : null,
          statusOnEntry: 'implementation',
          status: 'success',
          cycle: 1,
        };
      }
    });
    return crId;
  }

  it('a CR-level redo whose update from its base conflicts still supersedes the phases', async () => {
    const crId = await implementedCr();
    const git = getGitService();
    vi.spyOn(git, 'ensureBareClone').mockResolvedValue();
    vi.spyOn(git, 'headSha').mockResolvedValue('e'.repeat(40));
    vi.spyOn(git, 'mergeIntoWorktree').mockResolvedValue({
      merged: false,
      conflicts: ['docs/design.md'],
    });

    const outcome = await recovery().redoFrom(
      crId,
      redoRequest({ updateBase: true, audit: act() }),
    );

    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done', kind: 'redo' });
    const [request] = await getRedoRequests().list(crId);
    expect(request).toMatchObject({
      outcome: 'update_conflicted',
      conflict: ['docs/design.md'],
      phasesSupersededAt: expect.any(Date),
    });
    // The phase row is superseded, not left completed for the new run to transition.
    expect(h.store.supersededPhases.has(PHASE)).toBe(true);
    expect(h.store.crProjections.get(crId)?.state.phases).toEqual([]);
    expect(h.store.workflowRuns?.get(workflowIdFor(crId))).toMatchObject({ generation: 1 });
  });

  it('a redo of a phase’s own step resets its phase and supersedes none', async () => {
    const crId = await implementedCr();
    state(crId, (s) => {
      s.position = {
        ...s.position,
        crStepKey: 'cr/default-cr-8',
        crStepIndex: 8,
        phaseId: PHASE,
        phaseIndex: 0,
        phaseStepKey: `phase:${PHASE}/default-phase-1`,
        phaseStepIndex: 1,
        activityType: 'developer',
      };
      s.park = null;
      s.gates = {};
      for (const [key, step] of Object.entries(s.steps)) {
        if (key.startsWith('cr/') && step.stepIndex < 8) step.status = 'success';
        if (key === 'cr/default-cr-8') step.status = 'running';
      }
    });

    const outcome = await recovery().redoFrom(
      crId,
      redoRequest({ stepKey: `phase:${PHASE}/default-phase-1`, audit: act() }),
    );

    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' });
    expect(h.store.supersededPhases.has(PHASE)).toBe(false);
    expect(h.store.implementationPhases.get(PHASE)?.status).toBe('pending');
  });
});

// A change request whose first start opened run 1, its state in run 1.
async function inRunOne(kind: Kind): Promise<string> {
  const crId = await crAt(kind);
  await getRecordPlacement().openRun({
    changeRequestId: crId,
    cause: { kind: 'start' },
    startedBy: 'auth0|operator',
  });
  state(crId, (s) => {
    s.run = 1;
    s.rounds = {};
  });
  return crId;
}

async function runsOf(crId: string) {
  return (await getRunHistory().runs(crId)).map((run) => ({
    number: run.number,
    reason: run.reason,
    redoRequestId: run.redoRequestId,
    ended: run.endReason,
    startedBy: run.startedBy,
  }));
}

const startedInput = (crId: string) => h.store.startedWorkflows.get(workflowIdFor(crId))?.input;

// The run a redo runs in (_plans/activity-data-model.md 3.1): a start-over (from the first step,
// applied) opens the next run by its redo request — once, however often it is asked, a crash before
// or after the workflow's start included — and hands the workflow a seed already on that run (`seedForRun`); any other
// redo carries on in the current run.
describe('redoFrom and the run history', () => {
  it('a start-over opens run 2 for its request, seeded as run 2, and makes it current', async () => {
    const crId = await inRunOne('failed');
    const outcome = await recovery().redoFrom(
      crId,
      redoRequest({ stepKey: FIRST_STEP, instructions: null, audit: act() }),
    );
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' });

    const [request] = await getRedoRequests().list(crId);
    expect(await runsOf(crId)).toEqual([
      {
        number: 1,
        reason: 'start',
        redoRequestId: null,
        ended: 'restarted',
        startedBy: 'auth0|operator',
      },
      {
        number: 2,
        reason: 'restart',
        redoRequestId: request?.id,
        ended: null,
        startedBy: 'auth0|operator',
      },
    ]);
    expect((await getRunHistory().currentRun(crId))?.number).toBe(2);
    // The seed handed over is the new run's own (`seedForRun`), so the workflow's first projection
    // changes nothing at the seed's identity.
    expect(startedInput(crId)).toMatchObject({ run: 2, continues: true });
    expect(h.store.crProjections.get(crId)?.state.run).toBe(2);
  });

  it('a repeated start-over opens one run', async () => {
    const crId = await inRunOne('failed');
    const context = act();
    const first = redoRequest({ stepKey: FIRST_STEP, instructions: null, audit: context });
    await recovery().redoFrom(crId, first);
    const again = await recovery().redoFrom(crId, first);
    expect(again).toMatchObject({ status: 'reused' });
    expect((await runsOf(crId)).map((run) => run.number)).toEqual([1, 2]);
  });

  it('a crash before the workflow’s start: the repeat starts it in the run it opened', async () => {
    const crId = await inRunOne('failed');
    const context = act();
    const asked = redoRequest({ stepKey: FIRST_STEP, instructions: null, audit: context });
    vi.spyOn(getWorkflowEngine(), 'startCrWorkflow').mockRejectedValueOnce(
      new Error('temporal is away'),
    );
    await expect(recovery().redoFrom(crId, asked)).rejects.toThrow('temporal is away');
    expect(h.store.startedWorkflows.size).toBe(0);
    expect((await runsOf(crId)).map((run) => run.number)).toEqual([1, 2]);

    const outcome = await recovery().redoFrom(crId, asked);
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' });
    expect((await runsOf(crId)).map((run) => run.number)).toEqual([1, 2]);
    expect(await getRedoRequests().list(crId)).toHaveLength(1);
    expect(startedInput(crId)).toMatchObject({ run: 2 });
  });

  it('a crash after the workflow’s start: the repeat finds the started run, one run opened', async () => {
    const crId = await inRunOne('failed');
    const context = act();
    const asked = redoRequest({ stepKey: FIRST_STEP, instructions: null, audit: context });
    // Temporal started it; the process died before the answer came back.
    const engine = getWorkflowEngine();
    const start = engine.startCrWorkflow.bind(engine);
    vi.spyOn(engine, 'startCrWorkflow').mockImplementationOnce(async (input) => {
      await start(input);
      throw new Error('the api went away');
    });
    await expect(recovery().redoFrom(crId, asked)).rejects.toThrow('the api went away');
    expect(h.store.startedWorkflows.size).toBe(1);

    expect(await recovery().redoFrom(crId, asked)).toMatchObject({ status: 'reused' });
    expect((await runsOf(crId)).map((run) => run.number)).toEqual([1, 2]);
    expect(startedInput(crId)).toMatchObject({ run: 2 });
  });

  it('a redo from a later step opens no run: the workflow carries on in the current one', async () => {
    const crId = await inRunOne('running');
    const outcome = await recovery().redoFrom(crId, redoRequest({ audit: act() }));
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' });
    expect(await runsOf(crId)).toEqual([
      { number: 1, reason: 'start', redoRequestId: null, ended: null, startedBy: 'auth0|operator' },
    ]);
    expect(startedInput(crId)).toMatchObject({ run: 1, continues: true });
    expect(h.store.crProjections.get(crId)?.state.run).toBe(1);
  });

  it('a change request from before run history, redone from a later step: no run is told', async () => {
    const crId = await crAt('running');
    const outcome = await recovery().redoFrom(crId, redoRequest({ audit: act() }));
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' });
    expect(startedInput(crId)).not.toHaveProperty('run');
  });
});
