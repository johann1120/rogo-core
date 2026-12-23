import {
  installProjectedInputUpdates,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
// The control routes preserve their public responses and audit facts while binding typed Updates
// to the current durable projection. The fake transport runs real input acceptance; statuses,
// parks and phase positions are explicit fixture checkpoints.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrStatus, PhaseStatus } from '../../src/change-requests/core/domain/workflow.js';
import { getCrControlInputs } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { reconcileCrInputs } from '../../src/change-requests/core/state/control-inputs.js';
import {
  type ControlSignal,
  sendControlSignal,
} from '../../src/change-requests/features/control.js';
import { CrNotControllableError } from '../../src/shared/core/domain/errors.js';
import {
  getWorkflowEngine,
  WorkflowRunClosedError,
  WorkflowUpdateUnconfirmedError,
} from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { HttpError } from '../../src/shared/features/_shared/httpErrors.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON_SUB = 'ada@example.com';
const PERSON = { 'x-test-user': PERSON_SUB };
// A System registered for the seeded customer (stage 4, 11): its Auth0 machine token's subject.
const SYSTEM_NAME = 'Control bot';
const SYSTEM = { 'x-test-user': 'control-client@clients' };
// A machine token no System is registered for.
const UNREGISTERED = { 'x-test-user': 'nobody-client@clients' };
const UNKNOWN_CR = '00000000-0000-4000-8000-0000000000ff';
const PHASE_ID = 'phase-1';

// ── fixtures ──────────────────────────────────────────────────────────────

// A draft, made where tests make one.
async function draftCr(h: TestHarness, title: string): Promise<string> {
  const res = await request(h.app).post('/api/dev/change-requests').set(PERSON).send({
    repositoryId: TEST_IDS.repositoryId,
    title,
    requirements: 'r',
  });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

// A change request at `status`: a draft stays one; any other is started (its workflow and its
// frozen definition exist), with an explicit projection at `status`. Whatever setup sent,
// emitted or published is forgotten, so a case asserts only what its control call did.
async function crAt(h: TestHarness, status: CrStatus, title = `a CR at ${status}`) {
  const id = await draftCr(h, title);
  if (status !== 'draft') {
    const started = await request(h.app).post(`/api/change-requests/${id}/start`).set(PERSON);
    expect(started.status).toBe(202);
    const cr = h.store.changeRequests.get(id);
    if (cr === undefined) throw new Error('no CR');
    h.store.changeRequests.set(id, { ...cr, status });
    expect(h.store.crDefinitions.has(id)).toBe(true);
  }
  setProjectedControlFixture(h.store, id, { status });
  forget(h);
  return id;
}

// The CR's one implementation phase, at `status`.
function phaseAt(h: TestHarness, crId: string, status: PhaseStatus): void {
  h.store.implementationPhases.set(PHASE_ID, {
    id: PHASE_ID,
    changeRequestId: crId,
    phaseNumber: 1,
    phaseName: 'P1 — the ledger',
    status,
    description: null,
    commitSha: null,
  });
  const cr = h.store.changeRequests.get(crId);
  setProjectedControlFixture(h.store, crId, {
    status: cr?.status ?? 'implementation',
    phaseId: PHASE_ID,
    stepIndex: 1,
  });
}

function forget(h: TestHarness): void {
  h.store.sentSignals.length = 0;
  h.store.sentUpdates.length = 0;
  h.store.cancelledWorkflows.clear();
  h.store.publishedEvents.length = 0;
  h.store.crStateTransitions.length = 0;
  h.audit.clear();
}

function stuck(h: TestHarness, id: string, attempt: number, reason: string | null): void {
  h.store.stuckWorkflows = new Map([[`cr-${id}`, { attempt, reason }]]);
}

function expectTypedInputs(h: TestHarness, expected: Record<string, unknown>[]): void {
  expect(h.store.sentSignals).toEqual([]);
  expect(h.store.sentUpdates).toHaveLength(expected.length);
  h.store.sentUpdates.forEach((update, i) => {
    expect(update).toMatchObject({
      workflowId: expect.stringMatching(/^cr-/),
      update: 'crInput',
      updateId: expect.stringMatching(/^input-/),
      deadlineMs: 3000,
    });
    expect(update.args).toHaveLength(1);
    expect(update.args[0]).toMatchObject(expected.at(i) ?? {});
  });
}

// ── expectations ──────────────────────────────────────────────────────────

function errorBody(code: string, message: string) {
  return { error: { code, message, correlationId: expect.any(String) } };
}

function refusedBody(id: string, reason: string) {
  return errorBody('CR_NOT_CONTROLLABLE', `CR ${id} cannot be controlled: ${reason}`);
}

function stuckSentence(attempt: number, reason: string | null): string {
  const detail = reason === null ? '' : ` — ${reason}`;
  return (
    'workflow-stuck: it cannot replay its own history ' +
    `(failed workflow task, attempt ${String(attempt)})${detail}. ` +
    'This happens when the workflow code changed while this change request was mid-run. ' +
    'Signals are accepted and never executed, so nothing sent here would run.'
  );
}

// What the published events say, without their clock.
function published(h: TestHarness) {
  return h.store.publishedEvents.map(({ occurredAt: _at, ...event }) => event);
}

// The redo requests written, without their clock and preview.
async function redoRows(id: string) {
  const rows = await getRedoRequests().list(id);
  return rows.map((row) => ({
    number: row.number,
    stepIndex: row.stepIndex,
    phaseId: row.phaseId,
    stepKey: row.stepKey,
    label: row.label,
    instructions: row.instructions,
    updateBase: row.updateBase,
    requestedBy: row.requestedBy,
    outcome: row.outcome,
    reason: row.reason,
  }));
}

async function nothingDone(h: TestHarness, id: string, status: CrStatus): Promise<void> {
  expect(h.store.sentSignals).toEqual([]);
  expect(h.store.sentUpdates).toEqual([]);
  expect([...h.store.cancelledWorkflows]).toEqual([]);
  expect(h.store.publishedEvents).toEqual([]);
  expect(h.store.crStateTransitions).toEqual([]);
  // A refused control is not a fact.
  expect(h.audit.events).toEqual([]);
  expect(await getRedoRequests().list(id)).toEqual([]);
  expect(h.store.changeRequests.get(id)?.status).toBe(status);
}

const post = (h: TestHarness, id: string, action: string, who = PERSON) =>
  request(h.app).post(`/api/change-requests/${id}/${action}`).set(who);

const redo = (h: TestHarness, id: string, body: object, who = PERSON) =>
  request(h.app).post(`/api/change-requests/${id}/redo`).set(who).send(body);

describe('control routes — baseline (jev Phase 0.1)', () => {
  let h: TestHarness;

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    await h.systems.add({
      name: SYSTEM_NAME,
      auth0ClientId: 'control-client',
      customerId: TEST_IDS.customerId,
      createdBy: 'ops@example.com',
    });
  });
  afterEach(() => {
    resetAllPorts();
  });

  // ── pause / resume / cancel, per status, by a person ──────────────────────

  type ControlOutcome =
    // 202: the CR workflow acknowledged its durable typed input.
    | 'accepted'
    // 202: a draft has no workflow — the api writes `cancelled` itself.
    | 'draft-cancelled'
    // 409 CR_NOT_CONTROLLABLE with this reason; nothing sent, nothing on the record.
    | { refused: string };

  const CONTROL_MATRIX: readonly {
    status: CrStatus;
    signal: ControlSignal;
    outcome: ControlOutcome;
  }[] = [
    // In progress, Resume requires a park or a projected pause to release.
    { status: 'design', signal: 'pause', outcome: 'accepted' },
    { status: 'design', signal: 'resume', outcome: { refused: 'kind_not_allowed' } },
    { status: 'design', signal: 'cancel', outcome: 'accepted' },
    { status: 'implementation', signal: 'pause', outcome: 'accepted' },
    { status: 'implementation', signal: 'resume', outcome: { refused: 'kind_not_allowed' } },
    { status: 'implementation', signal: 'cancel', outcome: 'accepted' },
    // Parked.
    { status: 'blocked', signal: 'pause', outcome: 'accepted' },
    { status: 'blocked', signal: 'resume', outcome: 'accepted' },
    { status: 'blocked', signal: 'cancel', outcome: 'accepted' },
    // Paused: a second pause is sent like the first.
    { status: 'paused', signal: 'pause', outcome: 'accepted' },
    { status: 'paused', signal: 'resume', outcome: 'accepted' },
    { status: 'paused', signal: 'cancel', outcome: 'accepted' },
    // A draft never started a workflow: cancel only.
    { status: 'draft', signal: 'pause', outcome: { refused: 'not-started' } },
    { status: 'draft', signal: 'resume', outcome: { refused: 'not-started' } },
    { status: 'draft', signal: 'cancel', outcome: 'draft-cancelled' },
    // A closed workflow takes no control; the reason is the status.
    { status: 'completed', signal: 'pause', outcome: { refused: 'completed' } },
    { status: 'completed', signal: 'resume', outcome: { refused: 'completed' } },
    { status: 'completed', signal: 'cancel', outcome: { refused: 'completed' } },
    { status: 'failed', signal: 'pause', outcome: { refused: 'failed' } },
    { status: 'failed', signal: 'resume', outcome: { refused: 'failed' } },
    { status: 'failed', signal: 'cancel', outcome: { refused: 'failed' } },
    { status: 'cancelled', signal: 'pause', outcome: { refused: 'cancelled' } },
    { status: 'cancelled', signal: 'resume', outcome: { refused: 'cancelled' } },
    { status: 'cancelled', signal: 'cancel', outcome: { refused: 'cancelled' } },
  ];

  for (const { status, signal, outcome } of CONTROL_MATRIX) {
    const what = typeof outcome === 'string' ? outcome : `409 ${outcome.refused}`;
    it(`${signal} on a ${status} CR, by a person: ${what}`, async () => {
      const id = await crAt(h, status);
      const res = await post(h, id, signal);

      if (typeof outcome === 'object') {
        expect(res.status).toBe(409);
        expect(res.body).toEqual(refusedBody(id, outcome.refused));
        if (outcome.refused === 'kind_not_allowed') {
          expectTypedInputs(h, [{ kind: signal }]);
          h.store.sentUpdates.length = 0;
        }
        await nothingDone(h, id, status);
        return;
      }

      expect(res.status).toBe(202);
      expect(res.body).toEqual({ data: { workflowId: `cr-${id}`, signal } });
      expect(h.audit.events).toEqual([
        {
          type: 'cr.control_requested',
          subject: { changeRequestId: id },
          payload: { action: signal, by: PERSON_SUB },
        },
      ]);
      expect(await getRedoRequests().list(id)).toEqual([]);

      if (outcome === 'accepted') {
        expectTypedInputs(h, [
          signal === 'resume' && status === 'paused' ? { kind: 'unpause' } : { kind: signal },
        ]);
        expect([...h.store.cancelledWorkflows]).toEqual([]);
        expect(h.store.publishedEvents).toEqual([]);
        expect(h.store.crStateTransitions).toEqual([]);
        // The status flip is the workflow's, over `cr.state.changed`.
        expect(h.store.changeRequests.get(id)?.status).toBe(status);
        return;
      }
      // draft-cancelled
      expect(h.store.sentSignals).toEqual([]);
      expect([...h.store.cancelledWorkflows]).toEqual([]);
      expect(h.store.changeRequests.get(id)?.status).toBe('cancelled');
      expect(h.store.crStateTransitions).toEqual([]);
      expect(h.store.crProjections.get(id)?.state.lifecycle).toMatchObject({
        kind: 'terminal',
        outcome: 'cancelled',
      });
      expect(published(h)).toMatchObject([
        {
          type: 'cr.state.changed',
          correlationId: expect.any(String),
          changeRequestId: id,
          data: {
            fromStatus: 'draft',
            toStatus: 'cancelled',
            reason: 'cancelled before it started',
          },
        },
        {
          type: 'cr.changed',
          correlationId: '',
          changeRequestId: id,
          data: { revision: expect.any(Number), reason: 'cr.status' },
        },
      ]);
    });
  }

  // Phase 7 — ONE workflow per change request: intake and phases run inline, so a control signal
  // goes to `cr-<id>` and nowhere else, whatever the status query says about a phase in flight.
  it('a pause mid-phase signals the one CR workflow only', async () => {
    const id = await crAt(h, 'implementation');
    phaseAt(h, id, 'in_progress');
    h.store.workflowQueryResults.set(`cr-${id}`, {
      currentPhaseId: PHASE_ID,
      currentPhaseIndex: 0,
    });
    const res = await post(h, id, 'pause');
    expect(res.status).toBe(202);
    expectTypedInputs(h, [{ kind: 'pause' }]);
  });

  const CLOSED_EXECUTIONS = [
    'completed',
    'failed',
    'cancelled',
    'terminated',
    'timed_out',
    'missing',
  ] as const;
  it.each(
    CLOSED_EXECUTIONS.flatMap((status) =>
      (['pause', 'cancel'] as const).map((signal) => ({ status, signal })),
    ),
  )('$signal on a $status execution performs the action', async ({ status, signal }) => {
    const id = await crAt(h, 'design_review');
    const workflowId = `cr-${id}`;
    const run = h.store.workflowRuns?.get(workflowId);
    if (run === undefined) throw new Error('Missing started workflow');
    if (status === 'missing') h.store.workflowRuns?.delete(workflowId);
    else run.status = status;
    const before = structuredClone(h.store.crProjections.get(id)?.state);
    const worktree = h.store.changeRequests.get(id)?.worktreePath;

    const res = await post(h, id, signal);

    expect(res.status).toBe(202);
    const state = h.store.crProjections.get(id)?.state;
    expect(h.store.sentUpdates).toEqual([]);
    expect(state?.generation).toBe(before?.generation);
    expect(state?.position).toEqual(before?.position);
    expect(h.store.changeRequests.get(id)?.status).toBe(
      signal === 'pause' ? 'paused' : 'cancelled',
    );
    expect(h.store.changeRequests.get(id)?.worktreePath).toBe(worktree);
    if (signal === 'pause') {
      expect(state?.control.paused).toBe(true);
      expect(state?.lifecycle).toEqual(before?.lifecycle);
    } else {
      expect(state?.lifecycle).toMatchObject({ kind: 'terminal', outcome: 'cancelled' });
      expect(h.store.publishedEvents).toContainEqual(
        expect.objectContaining({ type: 'cr.workflow.cancelled' }),
      );
    }
    expect(await getCrControlInputs().pending(100)).toEqual([]);
  });

  it.each([
    'pause',
    'cancel',
  ] as const)('%s stops an execution that cannot replay and applies the action', async (signal) => {
    const id = await crAt(h, 'design_review');
    const runId = h.store.workflowRuns?.get(`cr-${id}`)?.runId;
    stuck(h, id, 4, 'nondeterminism');

    const res = await post(h, id, signal);

    expect(res.status).toBe(202);
    expect(h.store.terminatedWorkflows).toContainEqual(
      expect.objectContaining({ workflowId: `cr-${id}`, runId }),
    );
    expect(h.store.changeRequests.get(id)?.status).toBe(
      signal === 'pause' ? 'paused' : 'cancelled',
    );
    expect(h.store.sentUpdates).toEqual([]);
  });

  it.each(
    (['closed', 'unconfirmed'] as const).flatMap((failure) =>
      (['pause', 'cancel'] as const).map((signal) => ({ failure, signal })),
    ),
  )('$signal recovers a $failure Update without requiring a second click', async ({
    failure,
    signal,
  }) => {
    const id = await crAt(h, 'design_review');
    const cause =
      failure === 'closed'
        ? new WorkflowRunClosedError(`cr-${id}`, undefined)
        : new WorkflowUpdateUnconfirmedError(`cr-${id}`, 'input-1');
    const update = vi.spyOn(getWorkflowEngine(), 'update').mockRejectedValueOnce(cause);

    const res = await post(h, id, signal);

    expect(res.status).toBe(202);
    expect(h.store.changeRequests.get(id)?.status).toBe(
      signal === 'pause' ? 'paused' : 'cancelled',
    );
    expect(update).toHaveBeenCalledTimes(1);
    const inputId = update.mock.calls[0]?.[0].updateId ?? '';
    expect(await getCrControlInputs().read(id, inputId)).toMatchObject({
      disposition: 'applied',
      receipt: { accepted: true, applied: true },
    });
    expect(await reconcileCrInputs()).toEqual({ applied: 0, pending: 0 });
  });

  it('Resume after a hard pause restarts the current step and keeps earlier work', async () => {
    const id = await crAt(h, 'design_review');
    finishedBefore(id);
    const before = structuredClone(h.store.crProjections.get(id)?.state);
    stuck(h, id, 4, 'nondeterminism');
    expect((await post(h, id, 'pause')).status).toBe(202);

    const resumed = await post(h, id, 'resume');

    expect(resumed.status).toBe(202);
    const after = h.store.crProjections.get(id)?.state;
    expect(after?.generation).toBe((before?.generation ?? 0) + 1);
    expect(after?.inputs).toContainEqual(
      expect.objectContaining({ kind: 'unpause', generation: after?.generation }),
    );
    expect(h.store.workflowRuns?.get(`cr-${id}`)?.status).toBe('running');
    expect(after?.position.crStepKey).toBe(before?.position.crStepKey);
    const afterSteps = new Map(Object.entries(after?.steps ?? {}));
    for (const [key, step] of Object.entries(before?.steps ?? {})) {
      if (step.stepIndex < (before?.position.crStepIndex ?? 0))
        expect(afterSteps.get(key)).toMatchObject({ status: 'skipped' });
    }
  });

  it('never stops a newer recovery generation for an old control input', async () => {
    const id = await crAt(h, 'design_review');
    const run = h.store.workflowRuns?.get(`cr-${id}`);
    if (run === undefined) throw new Error('Missing started workflow');
    run.generation = 1;
    stuck(h, id, 4, 'nondeterminism');

    const res = await post(h, id, 'cancel');

    expect(res.status).toBe(409);
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
    expect(h.store.changeRequests.get(id)?.status).toBe('design_review');
  });

  // ── redo, per status, by a person ─────────────────────────────────────────
  //
  // The one redo (`CrRecovery.redoFrom`, _plans/one-redo-always-available.md): the run the page
  // showed (`expectedRunId`) is terminated and the next generation's run starts at the step, every
  // step before it kept; nothing is sent to the workflow. Refused only when nothing can run — a
  // draft, a completed one — or a step before it did not finish. Cancelled and failed ones are
  // redone too.

  type RedoOutcome = 'redone' | { refused: string };

  const NOT_STARTED = 'NOT_STARTED: A draft: no workflow was ever started.';
  const COMPLETED =
    'COMPLETED: It is completed: its work has landed, and a new change request redoes it. Nothing was done.';

  // The run the CR page shows: what the preview names as `runId`.
  const runOf = (id: string): string => h.store.workflowRuns?.get(`cr-${id}`)?.runId ?? 'no-run';

  // A change request at `status` whose run reached its step (CR step `stepIndex`, else where its
  // status puts it): every CR step before the one it is on finished — skipped, which needs no
  // delivery record — as a run that reached it leaves them.
  async function redoableAt(status: CrStatus, stepIndex?: number): Promise<string> {
    const id = await crAt(h, status);
    finishedBefore(id, stepIndex);
    return id;
  }

  function finishedBefore(id: string, stepIndex?: number): void {
    const status = h.store.changeRequests.get(id)?.status ?? 'design';
    const state = setProjectedControlFixture(h.store, id, {
      status,
      ...(stepIndex !== undefined && { stepIndex }),
    });
    for (const [key, step] of Object.entries(state.steps)) {
      if (key.startsWith('cr/') && step.stepIndex < state.position.crStepIndex) {
        step.status = 'skipped';
      }
    }
    forget(h);
  }

  // A redo the page sends: the run it showed, unless the case names another.
  const redoNow = (id: string, body: object) => redo(h, id, { expectedRunId: runOf(id), ...body });

  // Redone: the run it was on terminated, generation 1 started at `stateKey` from it, nothing sent
  // to the workflow, the request applied, the redo and its recovery on the record.
  function expectRedone(
    id: string,
    oldRunId: string,
    expected: {
      stateKey: string;
      redoNumber?: number;
      payload: Record<string, unknown>;
      subject?: Record<string, unknown>;
    },
  ): void {
    expect(h.store.sentSignals).toEqual([]);
    expect(h.store.sentUpdates).toEqual([]);
    expect(h.store.terminatedWorkflows).toEqual([
      expect.objectContaining({ workflowId: `cr-${id}`, runId: oldRunId }),
    ]);
    expect(h.store.workflowRuns?.get(`cr-${id}`)).toMatchObject({
      status: 'running',
      generation: 1,
      restartOf: oldRunId,
    });
    const projection = h.store.crProjections.get(id);
    expect(projection?.generation).toBe(1);
    expect(projection?.state.lifecycle).toEqual({ kind: 'active' });
    expect(projection?.state.position.phaseStepKey ?? projection?.state.position.crStepKey).toBe(
      expected.stateKey,
    );
    expect(h.audit.ofType('cr.recovery_requested').map((e) => e.payload)).toEqual([
      expect.objectContaining({
        kind: 'redo',
        cause: 'redo',
        runId: oldRunId,
        by: PERSON_SUB,
        result: 'done',
        refusal: null,
      }),
    ]);
    // A redo is not a `cr.control_requested`: it has its own fact.
    expect(h.audit.ofType('cr.control_requested')).toEqual([]);
    expect(h.audit.ofType('cr.redo_requested')).toEqual([
      {
        type: 'cr.redo_requested',
        subject: expected.subject ?? { changeRequestId: id },
        payload: {
          redoNumber: expected.redoNumber ?? 1,
          updateBase: false,
          by: PERSON_SUB,
          instructionsChars: 0,
          ...expected.payload,
        },
      },
    ]);
  }

  // Refused: nothing terminated or started, nothing sent, no request filed. `audited`: the refusal
  // reached `redoFrom`, which records it (`cr.recovery_requested`, refused); a refusal before it
  // (a draft, no definition, no such step) records nothing.
  async function expectNotRedone(
    id: string,
    status: CrStatus,
    oldRunId: string,
    audited: string | null,
  ): Promise<void> {
    expect(h.store.sentSignals).toEqual([]);
    expect(h.store.sentUpdates).toEqual([]);
    expect(h.store.terminatedWorkflows ?? []).toEqual([]);
    expect(h.store.workflowRuns?.get(`cr-${id}`)?.runId ?? 'no-run').toBe(oldRunId);
    expect(h.store.publishedEvents).toEqual([]);
    expect(h.store.crStateTransitions).toEqual([]);
    expect(await getRedoRequests().list(id)).toEqual([]);
    expect(h.store.changeRequests.get(id)?.status).toBe(status);
    expect(
      h.audit.events.map((e) => [e.type, (e.payload as { refusal?: unknown }).refusal]),
    ).toEqual(audited === null ? [] : [['cr.recovery_requested', audited]]);
  }

  // CR level: the person redoes the solution architect (CR step 2).
  const CR_REDO_MATRIX: readonly { status: CrStatus; outcome: RedoOutcome }[] = [
    { status: 'design', outcome: 'redone' },
    { status: 'implementation', outcome: 'redone' },
    { status: 'blocked', outcome: 'redone' },
    { status: 'paused', outcome: 'redone' },
    { status: 'draft', outcome: { refused: NOT_STARTED } },
    { status: 'completed', outcome: { refused: COMPLETED } },
    { status: 'failed', outcome: 'redone' },
    { status: 'cancelled', outcome: 'redone' },
  ];

  for (const { status, outcome } of CR_REDO_MATRIX) {
    const what = typeof outcome === 'string' ? outcome : `409 ${outcome.refused.split(':')[0]}`;
    it(`redo (CR level) on a ${status} CR, by a person: ${what}`, async () => {
      const id = await redoableAt(status, status === 'design' ? 2 : undefined);
      const oldRunId = runOf(id);
      const res = await redoNow(id, { activityType: 'solution_architect' });

      if (typeof outcome === 'object') {
        expect(res.status).toBe(409);
        expect(res.body).toEqual(refusedBody(id, outcome.refused));
        await expectNotRedone(id, status, oldRunId, status === 'draft' ? null : 'COMPLETED');
        return;
      }

      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(res.body).toEqual({
        data: {
          workflowId: `cr-${id}`,
          activityType: 'solution_architect',
          stepIndex: 2,
          requestNumber: 1,
        },
      });
      expectRedone(id, oldRunId, {
        stateKey: 'cr/default-cr-2',
        payload: { stepIndex: 2, stepKey: 'default-cr-2--', label: 'Solution Architect' },
      });
      expect(await redoRows(id)).toEqual([
        {
          number: 1,
          stepIndex: 2,
          phaseId: null,
          stepKey: 'default-cr-2--',
          label: 'Solution Architect',
          instructions: null,
          updateBase: false,
          requestedBy: PERSON_SUB,
          outcome: 'applied',
          reason: null,
        },
      ]);
    });
  }

  // Phase level: the person redoes the developer (phase step 1) of the CR's phase.
  const PHASE_REDO_MATRIX: readonly {
    status: CrStatus;
    phase: PhaseStatus;
    outcome: RedoOutcome;
  }[] = [
    { status: 'implementation', phase: 'in_progress', outcome: 'redone' },
    { status: 'blocked', phase: 'blocked', outcome: 'redone' },
    { status: 'blocked', phase: 'in_progress', outcome: 'redone' },
    { status: 'paused', phase: 'in_progress', outcome: 'redone' },
    { status: 'draft', phase: 'in_progress', outcome: { refused: NOT_STARTED } },
    { status: 'completed', phase: 'completed', outcome: { refused: COMPLETED } },
    { status: 'failed', phase: 'failed', outcome: 'redone' },
    { status: 'cancelled', phase: 'cancelled', outcome: 'redone' },
  ];

  for (const { status, phase, outcome } of PHASE_REDO_MATRIX) {
    const what = typeof outcome === 'string' ? outcome : `409 ${outcome.refused.split(':')[0]}`;
    it(`redo (phase level) on a ${status} CR, its phase ${phase}, by a person: ${what}`, async () => {
      const id = await crAt(h, status);
      phaseAt(h, id, phase);
      forget(h);
      const oldRunId = runOf(id);
      const res = await redoNow(id, { activityType: 'developer', phaseId: PHASE_ID });

      if (typeof outcome === 'object') {
        expect(res.status).toBe(409);
        expect(res.body).toEqual(refusedBody(id, outcome.refused));
        await expectNotRedone(id, status, oldRunId, status === 'draft' ? null : 'COMPLETED');
        return;
      }

      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(res.body).toEqual({
        data: {
          workflowId: `cr-${id}`,
          activityType: 'developer',
          stepIndex: 1,
          phaseId: PHASE_ID,
          requestNumber: 1,
        },
      });
      expectRedone(id, oldRunId, {
        stateKey: `phase:${PHASE_ID}/default-phase-1`,
        subject: { changeRequestId: id, phaseId: PHASE_ID },
        payload: {
          stepIndex: 1,
          stepKey: 'phase-1--default-phase-1--',
          label: 'Phase 1: Developer',
        },
      });
      expect(await redoRows(id)).toEqual([
        {
          number: 1,
          stepIndex: 1,
          phaseId: PHASE_ID,
          stepKey: 'phase-1--default-phase-1--',
          label: 'Phase 1: Developer',
          instructions: null,
          updateBase: false,
          requestedBy: PERSON_SUB,
          outcome: 'applied',
          reason: null,
        },
      ]);
    });
  }

  // ── redo: what the step resolves to, and what rides along ─────────────────

  describe('redo — the step it lands on', () => {
    it('a reviewer lands on the gate that hosts it', async () => {
      const id = await redoableAt('blocked', 3);
      const oldRunId = runOf(id);
      const res = await redoNow(id, { activityType: 'design_review_l1' });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(res.body).toEqual({
        data: {
          workflowId: `cr-${id}`,
          activityType: 'design_review_l1',
          stepIndex: 3,
          requestNumber: 1,
        },
      });
      expectRedone(id, oldRunId, {
        stateKey: 'cr/default-cr-3',
        payload: { stepIndex: 3, stepKey: 'default-cr-3--', label: 'Design review' },
      });
    });

    it('`implementation` lands on the phases step, keyed by every phase’s first model step', async () => {
      const id = await redoableAt('implementation');
      const oldRunId = runOf(id);
      const res = await redoNow(id, { activityType: 'implementation' });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(res.body).toEqual({
        data: {
          workflowId: `cr-${id}`,
          activityType: 'implementation',
          stepIndex: 9,
          requestNumber: 1,
        },
      });
      expectRedone(id, oldRunId, {
        stateKey: 'cr/default-cr-9',
        payload: {
          stepIndex: 9,
          stepKey: 'phase-*--default-phase-1--',
          label: 'The implementation',
        },
      });
    });

    it('instructions are trimmed, scrubbed into the audit, and counted; updateBase rides along', async () => {
      const id = await redoableAt('blocked');
      const res = await redoNow(id, {
        activityType: 'solution_architect',
        instructions: '  Keep the ledger in cents.  ',
        updateBase: true,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(h.audit.ofType('cr.redo_requested')).toEqual([
        {
          type: 'cr.redo_requested',
          subject: { changeRequestId: id },
          payload: {
            redoNumber: 1,
            stepIndex: 2,
            stepKey: 'default-cr-2--',
            label: 'Solution Architect',
            updateBase: true,
            by: PERSON_SUB,
            instructions: 'Keep the ledger in cents.',
            instructionsChars: 25,
          },
        },
      ]);
      expect(await redoRows(id)).toEqual([
        expect.objectContaining({
          number: 1,
          stepIndex: 2,
          stepKey: 'default-cr-2--',
          instructions: 'Keep the ledger in cents.',
          updateBase: true,
          requestedBy: PERSON_SUB,
        }),
      ]);
    });

    it('whitespace-only instructions are none', async () => {
      const id = await redoableAt('blocked');
      const res = await redoNow(id, { activityType: 'solution_architect', instructions: '   ' });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(h.audit.ofType('cr.redo_requested').map((e) => e.payload)).toEqual([
        {
          redoNumber: 1,
          stepIndex: 2,
          stepKey: 'default-cr-2--',
          label: 'Solution Architect',
          updateBase: false,
          by: PERSON_SUB,
          instructionsChars: 0,
        },
      ]);
      expect((await redoRows(id)).map((r) => r.instructions)).toEqual([null]);
    });

    it('a second redo is request 2, in the next generation again', async () => {
      const id = await redoableAt('blocked');
      expect((await redoNow(id, { activityType: 'solution_architect' })).status).toBe(202);
      const firstRestart = runOf(id);
      const second = await redoNow(id, { activityType: 'solution_architect' });
      expect(second.status, JSON.stringify(second.body)).toBe(202);
      expect(second.body.data).toEqual({
        workflowId: `cr-${id}`,
        activityType: 'solution_architect',
        stepIndex: 2,
        requestNumber: 2,
      });
      expect(h.store.sentUpdates).toEqual([]);
      expect(h.store.workflowRuns?.get(`cr-${id}`)).toMatchObject({
        generation: 2,
        restartOf: firstRestart,
      });
      expect((await redoRows(id)).map((r) => [r.number, r.outcome])).toEqual([
        [1, 'applied'],
        [2, 'applied'],
      ]);
      expect(
        h.audit.ofType('cr.redo_requested').map((e) => [e.type, e.payload.redoNumber]),
      ).toEqual([
        ['cr.redo_requested', 1],
        ['cr.redo_requested', 2],
      ]);
    });
  });

  // ── redo: its refusals ────────────────────────────────────────────────────

  describe('redo — refusals', () => {
    it('409 NO_SUCH_STEP for a phase’s own step at CR level: pass phaseId', async () => {
      const id = await redoableAt('implementation');
      const oldRunId = runOf(id);
      const res = await redoNow(id, { activityType: 'phase_planner' });
      expect(res.status).toBe(409);
      expect(res.body).toEqual(
        refusedBody(
          id,
          "NO_SUCH_STEP: phase_planner is a step of a phase: pass phaseId to redo a phase's own step. Nothing was done.",
        ),
      );
      await expectNotRedone(id, 'implementation', oldRunId, null);
    });

    // final-review-sends-fixes-to-developer 3.1: `developer` produces the final review (CR step
    // 9) too, so at CR level it names that gate — refused here only because the phases before it
    // (step 8) are still running. With a phaseId it names the phase's own step.
    it('409 for developer at CR level: it names the final review gate, whose phases still run', async () => {
      const id = await redoableAt('implementation');
      const oldRunId = runOf(id);
      const res = await redoNow(id, { activityType: 'developer' });
      expect(res.status).toBe(409);
      expect(res.body).toEqual(
        refusedBody(
          id,
          'PREDECESSOR_NOT_FINISHED: The step before it, cr/default-cr-9, is running, not finished: a redo runs again from a step whose steps before it finished. Nothing was done.',
        ),
      );
      await expectNotRedone(id, 'implementation', oldRunId, 'PREDECESSOR_NOT_FINISHED');
    });

    it('an earlier phase’s step is redone, whatever that phase’s status', async () => {
      const id = await crAt(h, 'implementation');
      phaseAt(h, id, 'completed');
      forget(h);
      const oldRunId = runOf(id);
      const res = await redoNow(id, { activityType: 'developer', phaseId: PHASE_ID });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(h.store.workflowRuns?.get(`cr-${id}`)).toMatchObject({
        generation: 1,
        restartOf: oldRunId,
      });
    });

    it('409 PREDECESSOR_NOT_FINISHED for a phase step the run has not reached', async () => {
      const id = await crAt(h, 'implementation');
      phaseAt(h, id, 'in_progress');
      forget(h);
      const oldRunId = runOf(id);
      // Remote CI (phase step 3): the developer before it is running, its gate pending.
      const res = await redoNow(id, { activityType: 'remote_ci', phaseId: PHASE_ID });
      expect(res.status).toBe(409);
      expect(res.body.error.message).toContain('PREDECESSOR_NOT_FINISHED');
      await expectNotRedone(id, 'implementation', oldRunId, 'PREDECESSOR_NOT_FINISHED');
    });

    it('409 NO_SUCH_STEP for an activity the phase does not run', async () => {
      const id = await crAt(h, 'implementation');
      phaseAt(h, id, 'in_progress');
      forget(h);
      const oldRunId = runOf(id);
      const res = await redoNow(id, { activityType: 'solution_architect', phaseId: PHASE_ID });
      expect(res.status).toBe(409);
      expect(res.body).toEqual(
        refusedBody(
          id,
          'NO_SUCH_STEP: It has no step solution_architect in its phases; nothing was done.',
        ),
      );
      await expectNotRedone(id, 'implementation', oldRunId, null);
    });

    it('409 STALE when the run the page showed is no longer the one', async () => {
      const id = await redoableAt('blocked');
      const oldRunId = runOf(id);
      const res = await redo(h, id, {
        activityType: 'solution_architect',
        expectedRunId: 'run-the-page-showed-earlier',
      });
      expect(res.status).toBe(409);
      expect(res.body).toEqual(
        refusedBody(
          id,
          `STALE: The request was made on run run-the-page-showed-earlier; its workflow is on run ${oldRunId} now. Nothing was done.`,
        ),
      );
      await expectNotRedone(id, 'blocked', oldRunId, 'STALE');
    });

    it('409 PREVIEW_CHANGED when the preview token no longer matches', async () => {
      const id = await redoableAt('blocked');
      const oldRunId = runOf(id);
      const res = await redoNow(id, {
        activityType: 'solution_architect',
        previewToken: 'stale-token',
      });
      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        error: {
          code: 'PREVIEW_CHANGED',
          message:
            'what this redo replaces changed since the preview was read — look again, then redo',
          correlationId: expect.any(String),
          retriable: false,
          remediation: 'show the new preview, then redo with its previewToken',
          details: { preview: expect.objectContaining({ previewToken: expect.any(String) }) },
        },
      });
      expect(res.body.error.details.preview.previewToken).not.toBe('stale-token');
      // The preview it carries is the one a fresh read answers.
      const fresh = await request(h.app)
        .get(`/api/change-requests/${id}/redo/preview`)
        .query({ activityType: 'solution_architect' })
        .set(PERSON);
      expect(res.body.error.details.preview.previewToken).toBe(fresh.body.data.previewToken);
      await expectNotRedone(id, 'blocked', oldRunId, null);
    });

    it('400 VALIDATION_FAILED without an activity type or the run it was shown', async () => {
      const id = await redoableAt('blocked');
      for (const body of [{ expectedRunId: runOf(id) }, { activityType: 'solution_architect' }]) {
        const res = await redo(h, id, body);
        expect(res.status).toBe(400);
        expect(res.body).toEqual({
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Validation failed',
            correlationId: expect.any(String),
            details: expect.any(Array),
          },
        });
      }
      await nothingDone(h, id, 'blocked');
    });
  });

  // ── a workflow that cannot replay ─────────────────────────────────────────

  describe('a stuck workflow — Pause/Cancel stop it; Resume requires replay', () => {
    const ACTIONS: readonly { name: string; call: (h: TestHarness, id: string) => request.Test }[] =
      [{ name: 'resume', call: (hh, id) => post(hh, id, 'resume') }];

    for (const { name, call } of ACTIONS) {
      it(`${name} on a blocked CR whose workflow cannot replay`, async () => {
        const id = await crAt(h, 'blocked');
        phaseAt(h, id, 'blocked');
        stuck(h, id, 7, 'Nondeterminism error');
        const res = await call(h, id);
        expect(res.status).toBe(409);
        expect(res.body).toEqual(refusedBody(id, stuckSentence(7, 'Nondeterminism error')));
        await nothingDone(h, id, 'blocked');
      });
    }

    // The redo is no signal: it terminates the run that cannot replay and starts the next one at
    // the step (the CR-12 case, _plans/one-redo-always-available.md).
    it('redo on a blocked CR whose workflow cannot replay: redone in its next run', async () => {
      const id = await crAt(h, 'blocked');
      phaseAt(h, id, 'blocked');
      stuck(h, id, 7, 'Nondeterminism error');
      forget(h);
      const oldRunId = h.store.workflowRuns?.get(`cr-${id}`)?.runId ?? 'no-run';
      const res = await redo(h, id, {
        activityType: 'developer',
        phaseId: PHASE_ID,
        expectedRunId: oldRunId,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(h.store.sentUpdates).toEqual([]);
      expect(h.store.workflowRuns?.get(`cr-${id}`)).toMatchObject({
        generation: 1,
        restartOf: oldRunId,
      });
    });

    it('the sentence without a reason', async () => {
      const id = await crAt(h, 'design');
      stuck(h, id, 3, null);
      const res = await post(h, id, 'resume');
      expect(res.status).toBe(409);
      expect(res.body).toEqual(refusedBody(id, stuckSentence(3, null)));
      await nothingDone(h, id, 'design');
    });

    it('a draft is cancelled without asking the workflow', async () => {
      const id = await crAt(h, 'draft');
      stuck(h, id, 7, 'Nondeterminism error');
      const res = await post(h, id, 'cancel');
      expect(res.status).toBe(202);
      expect(h.store.changeRequests.get(id)?.status).toBe('cancelled');
    });

    it('a closed CR is refused for its status first', async () => {
      const id = await crAt(h, 'completed');
      stuck(h, id, 7, 'Nondeterminism error');
      const res = await post(h, id, 'cancel');
      expect(res.status).toBe(409);
      expect(res.body).toEqual(refusedBody(id, 'completed'));
      await nothingDone(h, id, 'completed');
    });
  });

  // ── who may call ──────────────────────────────────────────────────────────

  describe('a System — the control routes do not declare allowsSystems()', () => {
    const SYSTEM_CALLS: readonly {
      name: string;
      send: (h: TestHarness, id: string) => request.Test;
    }[] = [
      { name: 'pause', send: (hh, id) => post(hh, id, 'pause', SYSTEM) },
      { name: 'resume', send: (hh, id) => post(hh, id, 'resume', SYSTEM) },
      { name: 'cancel', send: (hh, id) => post(hh, id, 'cancel', SYSTEM) },
      {
        name: 'redo',
        send: (hh, id) => redo(hh, id, { activityType: 'solution_architect' }, SYSTEM),
      },
      {
        name: 'redo (phase)',
        send: (hh, id) => redo(hh, id, { activityType: 'developer', phaseId: PHASE_ID }, SYSTEM),
      },
    ];

    for (const status of ['blocked', 'paused', 'design', 'draft', 'completed'] as const) {
      for (const { name, send } of SYSTEM_CALLS) {
        it(`${name} on a ${status} CR: 403 SYSTEM_NOT_ALLOWED, nothing done`, async () => {
          const id = await crAt(h, status);
          phaseAt(h, id, 'in_progress');
          const res = await send(h, id);
          expect(res.status).toBe(403);
          expect(res.body).toEqual(
            errorBody('SYSTEM_NOT_ALLOWED', `${SYSTEM_NAME} may not call this route`),
          );
          await nothingDone(h, id, status);
        });
      }
    }

    it('a System is refused before the body is validated', async () => {
      const id = await crAt(h, 'blocked');
      const res = await redo(h, id, {}, SYSTEM);
      expect(res.status).toBe(403);
      expect(res.body).toEqual(
        errorBody('SYSTEM_NOT_ALLOWED', `${SYSTEM_NAME} may not call this route`),
      );
    });

    it('a machine token no System is registered for: 403 UNKNOWN_SYSTEM', async () => {
      const id = await crAt(h, 'blocked');
      for (const action of ['pause', 'resume', 'cancel'] as const) {
        const res = await post(h, id, action, UNREGISTERED);
        expect(res.status).toBe(403);
        expect(res.body).toEqual(
          errorBody('UNKNOWN_SYSTEM', 'No system is registered for client nobody-client'),
        );
      }
      const res = await redo(h, id, { activityType: 'solution_architect' }, UNREGISTERED);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('UNKNOWN_SYSTEM');
      await nothingDone(h, id, 'blocked');
    });
  });

  // ── unknown change request ────────────────────────────────────────────────

  describe('a change request that does not exist', () => {
    for (const action of ['pause', 'resume', 'cancel'] as const) {
      it(`${action}: 404`, async () => {
        const res = await post(h, UNKNOWN_CR, action);
        expect(res.status).toBe(404);
        expect(res.body).toEqual(errorBody('NOT_FOUND', `ChangeRequest ${UNKNOWN_CR} not found`));
        expect(h.store.sentSignals).toEqual([]);
        expect(h.audit.events).toEqual([]);
      });
    }

    it('redo: 404', async () => {
      const res = await redo(h, UNKNOWN_CR, {
        activityType: 'solution_architect',
        expectedRunId: 'run-1',
      });
      expect(res.status).toBe(404);
      expect(res.body).toEqual(errorBody('NOT_FOUND', `ChangeRequest ${UNKNOWN_CR} not found`));
      expect(h.store.sentSignals).toEqual([]);
      expect(h.audit.events).toEqual([]);
    });
  });

  // ── a signal that fails ───────────────────────────────────────────────────

  it('pause: 500 when the signal fails, and no fact is emitted', async () => {
    const id = await crAt(h, 'design');
    h.store.updateShouldFail = new Error('temporal unreachable');
    const res = await post(h, id, 'pause');
    expect(res.status).toBe(500);
    expect(res.body).toEqual(errorBody('INTERNAL_ERROR', 'Internal server error'));
    await nothingDone(h, id, 'design');
  });

  // ── sendControlSignal, called with no `by` (the frozen operator's resume) ──

  describe('sendControlSignal called directly with no `by`', () => {
    for (const signal of ['pause', 'resume'] as const) {
      it(`${signal}: the record names system:operator`, async () => {
        const id = await crAt(h, 'blocked');
        await expect(sendControlSignal(id, signal)).resolves.toEqual({
          workflowId: `cr-${id}`,
          signal,
        });
        expectTypedInputs(h, [{ kind: signal }]);
        expect(h.audit.events).toEqual([
          {
            type: 'cr.control_requested',
            subject: { changeRequestId: id },
            payload: { action: signal, by: 'system:operator' },
          },
        ]);
      });
    }

    it('cancel: accepted typed input records system:operator', async () => {
      const id = await crAt(h, 'blocked');
      await expect(sendControlSignal(id, 'cancel')).resolves.toEqual({
        workflowId: `cr-${id}`,
        signal: 'cancel',
      });
      expectTypedInputs(h, [{ kind: 'cancel' }]);
      expect([...h.store.cancelledWorkflows]).toEqual([]);
      expect(h.audit.events).toEqual([
        {
          type: 'cr.control_requested',
          subject: { changeRequestId: id },
          payload: { action: 'cancel', by: 'system:operator' },
        },
      ]);
    });

    it('cancel of a draft: written cancelled, the record names system:operator', async () => {
      const id = await crAt(h, 'draft');
      await expect(sendControlSignal(id, 'cancel')).resolves.toEqual({
        workflowId: `cr-${id}`,
        signal: 'cancel',
      });
      expect(h.store.changeRequests.get(id)?.status).toBe('cancelled');
      expect(h.audit.events).toEqual([
        {
          type: 'cr.control_requested',
          subject: { changeRequestId: id },
          payload: { action: 'cancel', by: 'system:operator' },
        },
      ]);
    });

    it('a refusal throws CrNotControllableError, not an HTTP error', async () => {
      const id = await crAt(h, 'draft');
      const refused = sendControlSignal(id, 'resume');
      await expect(refused).rejects.toBeInstanceOf(CrNotControllableError);
      await expect(refused).rejects.toThrow(`CR ${id} cannot be controlled: not-started`);
      await nothingDone(h, id, 'draft');
    });

    it('an unknown change request throws a 404 HttpError', async () => {
      const missing = sendControlSignal(UNKNOWN_CR, 'resume');
      await expect(missing).rejects.toBeInstanceOf(HttpError);
      await expect(missing).rejects.toMatchObject({
        statusCode: 404,
        code: 'NOT_FOUND',
        message: `ChangeRequest ${UNKNOWN_CR} not found`,
      });
    });
  });
});
