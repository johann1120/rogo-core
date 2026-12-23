// Phase 10 — pause / resume / cancel translate an HTTP call into one of the
// already-wired Temporal control signals (P10-D1). No engine change: the
// signal sets a state flag the interpreter reads at its next gate, and the
// authoritative status flip arrives over `cr.state.changed`.

import { setTimeout as pause } from 'node:timers/promises';

import {
  type CrEvidenceRef,
  type CrFindingDecision,
  type GrantGateBudgetBody,
  isTerminalCrStatus,
  type RedoBody,
  type RedoPreviewView,
  type RedoRequestView,
  redoPreviewSchema,
  workflowStuckSentence,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { crLogger, getLogger } from '../../logger.js';
import { agentField } from '../../platform/core/audit/action.js';
import { personText } from '../../platform/core/audit/text.js';
import { emitAudit } from '../../platform/core/ports/AuditEmitter.port.js';
import type { ActionAuditContext } from '../../shared/core/domain/action-audit.js';
import {
  actorFromId,
  actorId,
  actorName,
  type RecordedActor,
} from '../../shared/core/domain/actor.js';
import { sha256 } from '../../shared/core/domain/content-digest.js';
import { CrNotControllableError } from '../../shared/core/domain/errors.js';
import { TimeoutError, withTimeout } from '../../shared/core/domain/timeout.js';
import type { ChangeRequest } from '../../shared/core/domain/types.js';
import { getEventPublisher } from '../../shared/core/ports/EventPublisher.port.js';
import {
  getWorkflowEngine,
  type WorkflowRun,
} from '../../shared/core/ports/WorkflowEngine.port.js';
import { notFound } from '../../shared/features/_shared/httpErrors.js';
import { labelParkAction } from '../core/decide/park-triage/action-labels.js';
import type { RecordedDefinition } from '../core/domain/definition-snapshot.js';
import type { CrStatus, WorkflowStepRow } from '../core/domain/workflow.js';
import { workflowIdFor } from '../core/domain/workflow-id.js';
import { readCrStateView } from '../core/pipeline/read-cr-state-view.js';
import { readRedoPreview } from '../core/pipeline/redo/preview.js';
import { isRedoRefusal, type RedoRefusal, redoRefusalOf } from '../core/pipeline/redo/refusal.js';
import { IMPLEMENTATION, type RedoTarget, stateStepKey } from '../core/pipeline/redo/target.js';
import { getChangeRequestService } from '../core/ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../core/ports/CrChangeNotifier.port.js';
import { getCrRecovery, type RecoveryRefusal } from '../core/ports/CrRecovery.port.js';
import { getCrStateProjection } from '../core/ports/CrStateProjection.port.js';
import { type CrStateProjection, getCrStateReader } from '../core/ports/CrStateReader.port.js';
import { getRedoRequests, type RedoRequest } from '../core/ports/RedoRequests.port.js';
import {
  type DeliverCrInput,
  deliverCrInput,
  requireCrInput,
} from '../core/state/control-inputs.js';
import { clearFor, statusOf } from '../core/state/index.js';
import { answersFinding } from '../core/state/input.js';
import { canonicalJson } from '../core/state/projection.js';
import { currentStepKey } from '../core/state/status.js';
import { validatedCrProjection } from '../core/state/validated-projection.js';
import type { CrStateView } from '../core/state/view.js';

export type ControlSignal = 'pause' | 'resume' | 'cancel';

export interface ControlResult {
  workflowId: string;
  signal: ControlSignal;
}

// Sending a Temporal signal always succeeds. It appends to the workflow's
// history and returns — it does NOT mean the workflow will act on it. A
// workflow that can no longer replay its own history (the usual cause: the
// workflow code changed under a run already in flight) accepts every signal
// and executes none of them.
//
// Every control endpoint used to return 200 on exactly that workflow, so a
// frozen change request looked identical to a working one: the operator
// pressed Redo six times, got six successes, and nothing moved. Asking first
// is the difference between "we told it" and "it will happen".
export async function assertWorkflowCanAct(id: string, workflowId: string): Promise<void> {
  const health = await getWorkflowEngine().health(workflowId);
  if (!health.stuck) return;
  getLogger().warn(
    { changeRequestId: id, workflowId, attempt: health.attempt, reason: health.reason },
    'cr.control.refused — workflow cannot replay',
  );
  throw new CrNotControllableError(id, workflowStuckSentence(health));
}

// The checks every control makes before it signals (`sendControlSignal`'s): the change request
// exists, has started, has not ended, and its workflow can act. A person's carry-on of a step-in
// makes them too (04-join-any-session).
export async function assertControllable(id: string): Promise<void> {
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);
  const projection = await getCrStateReader().read(id);
  if (projection === null) throw new CrNotControllableError(id, 'state-unavailable');
  const status = statusOf(projection.state);
  if (status === 'draft') throw new CrNotControllableError(id, 'not-started');
  if (isTerminalCrStatus(status)) throw new CrNotControllableError(id, status);
  await assertWorkflowCanAct(id, workflowIdFor(cr.id));
}

// Phase 7: ONE workflow per change request — intake and phases run inline —
// so a control signal goes to `cr-<id>` and nowhere else.
// Deleting a CR drops its row and its worktree. A still-running Temporal
// workflow would be orphaned and fail on its next DB touch, so cancel it
// first. Only the parent needs cancelling: both children are started with
// ParentClosePolicy.REQUEST_CANCEL and close with it.
//
// A cancel that fails does NOT block the delete — a workflow that already
// closed (crashed run, retention expiry) is exactly the case where deleting
// is what you want. It is logged, never swallowed silently.
//
// A CR with no state record is stranded on an older workflow version: no worker runs its queue,
// so a cancel would never be acted on and its run would stay open. Its run is terminated instead,
// as its restart does (`restart-stranded.ts`); one already closed is fine.
export async function stopWorkflowForDelete(crId: string): Promise<void> {
  const projection = await getCrStateReader().read(crId);
  if (projection !== null) {
    const status = statusOf(projection.state);
    if (status === 'draft' || isTerminalCrStatus(status)) return;
  }
  const workflowId = workflowIdFor(crId);
  try {
    if (projection === null) {
      await getWorkflowEngine().terminate(
        workflowId,
        'deleted: stranded on an older workflow version',
      );
      return;
    }
    await getWorkflowEngine().cancel(workflowId);
  } catch (error) {
    getLogger().warn(
      { changeRequestId: crId, workflowId, err: error },
      'cancel before CR delete failed — workflow already closed or unreachable',
    );
  }
}

// A draft has no workflow to cancel: the api writes `cancelled` itself, as
// the workflow's terminal step would — through the state service, so the
// event is written with it — then fans the event out and bumps the CR page.
// An Epic's draft whose earlier CR was cancelled is cancelled this way from
// the work item pane (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4f).
async function cancelDraft(id: string): Promise<ControlResult> {
  const projected = await getCrStateReader().read(id);
  if (projected?.state.lifecycle.kind !== 'draft')
    throw new CrNotControllableError(id, 'not-draft');
  const next = clearFor(projected.state, {
    kind: 'terminal',
    outcome: 'cancelled',
    at: new Date().toISOString(),
  }).state;
  const write = await getCrStateProjection().project(
    next,
    next.correlationId,
    'cancelled before it started',
  );
  if (write.outcome !== 'stale') {
    if (write.event !== undefined) await getEventPublisher().publish(write.event);
    await getCrChangeNotifier().bump(id, 'cr.status');
  }
  return { workflowId: workflowIdFor(id), signal: 'cancel' };
}

// Who asked for a control action, on the record (_plans/cr-retro/detailed-design.md §4, 1.2a):
// emitted here, where every caller passes — the routes with the person, the frozen operator's
// automatic resume with the default — and only once the signal went out. An agent's act carries
// its context onto the same line (_plans/change-request-agent-interface.md 2.7).
function controlRequested(
  id: string,
  action: ControlSignal,
  by: string,
  context: ActionAuditContext | undefined,
): void {
  emitAudit({
    type: 'cr.control_requested',
    subject: { changeRequestId: id },
    payload: { action, by, ...agentField(context, 'done') },
  });
}

// `context` is the agent interface's act (_plans/change-request-agent-interface.md 2.7): its
// tool, decision, reason, approver and execution id go onto the `cr.control_requested` line.
// An approved environment resume supplies its immutable projection and execution-bound source.
// Its durable input is reused on retry; it must never refresh onto a later park. Sequence and
// execution epoch may advance through Continue-As-New while the same canonical park persists.
export interface CapturedControlInput {
  readonly projection: CrStateProjection;
  readonly source: CrEvidenceRef;
}

function capturedIdentity(projection: CrStateProjection): string {
  const { state } = projection;
  return canonicalJson({
    crId: state.crId,
    generation: projection.generation,
    lifecycle: state.lifecycle,
    position: state.position,
    park: state.park,
    paused: state.control.paused,
  });
}

function validateCapturedControl(
  id: string,
  exact: CapturedControlInput,
  current: CrStateProjection,
): CrStateProjection {
  let projection: CrStateProjection;
  try {
    projection = {
      ...exact.projection,
      state: validatedCrProjection(id, exact.projection),
      updatedAt: new Date(exact.projection.updatedAt).toISOString(),
    };
  } catch (error) {
    crLogger(id, { op: 'control.captured' }).warn({ err: error }, 'control.captured_state_invalid');
    throw new CrNotControllableError(id, 'state-invalid', { cause: error });
  }
  if (capturedIdentity(projection) !== capturedIdentity(current))
    throw new CrNotControllableError(id, 'state-changed');
  return projection;
}

async function assertCapturedStillCurrent(
  id: string,
  projection: CrStateProjection,
): Promise<void> {
  const fresh = await getCrStateReader().read(id);
  if (fresh === null || capturedIdentity(projection) !== capturedIdentity(fresh))
    throw new CrNotControllableError(id, 'state-changed');
}

export async function decideFinding(
  id: string,
  answer: CrFindingDecision,
  expected: { generation: number; parkId: string; executionId: string },
  by: string,
  context?: ActionAuditContext,
): Promise<void> {
  const projection = await getCrStateReader().read(id);
  if (
    projection?.generation !== expected.generation ||
    projection.state.park?.id !== expected.parkId ||
    !answersFinding(projection.state, answer)
  )
    throw new CrNotControllableError(id, 'finding-changed');
  await assertWorkflowCanAct(id, workflowIdFor(id));
  await assertCapturedStillCurrent(id, projection);
  const { inputId } = await requireCrInput({
    changeRequestId: id,
    projection,
    action: { kind: 'decide_finding', by, ...answer },
    source: findingSource(expected.executionId),
    data: { by, ...(context !== undefined && { audit: context }) },
  });
  emitAudit({
    type: 'cr.control_requested',
    subject: { changeRequestId: id },
    payload: {
      action: 'decide_finding',
      by,
      ...answer,
      reason: personText(answer.reason),
      inputId,
      generation: expected.generation,
      parkId: expected.parkId,
      ...agentField(context, 'done'),
    },
  });
}

export function findingSource(executionId: string) {
  return { kind: 'control' as const, id: `act-finding-${executionId}` };
}

export async function sendControlSignal(
  id: string,
  signal: ControlSignal,
  by = 'system:operator',
  context?: ActionAuditContext,
  captured?: CapturedControlInput,
): Promise<ControlResult> {
  const exact = captured === undefined ? undefined : structuredClone(captured);
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);
  const current = await getCrStateReader().read(id);
  if (current === null) throw new CrNotControllableError(id, 'state-unavailable');
  const projection = exact === undefined ? current : validateCapturedControl(id, exact, current);
  const status = statusOf(projection.state);
  if (status === 'draft') {
    if (signal !== 'cancel') throw new CrNotControllableError(id, 'not-started');
    const result = await cancelDraft(id);
    controlRequested(id, signal, by, context);
    return result;
  }
  if (isTerminalCrStatus(status)) throw new CrNotControllableError(id, status);
  const workflowId = workflowIdFor(id);
  await assertControlBeforeDelivery(id, signal, projection, exact !== undefined);
  const kind = signal === 'resume' && projection.state.control.paused ? 'unpause' : signal;
  await requestCrWideControl(
    {
      changeRequestId: id,
      action: { kind },
      projection,
      ...(exact === undefined ? {} : { source: exact.source }),
      data: {
        by,
        ...(context === undefined ? {} : { audit: context }),
        ...(exact === undefined ? {} : { executionEpoch: projection.state.executionEpoch }),
      },
    },
    by,
    context,
  );
  controlRequested(id, signal, by, context);
  if (signal === 'resume' || signal === 'cancel')
    await labelParkAction(id, status, { kind: signal }, by);
  return { workflowId, signal };
}

async function assertControlBeforeDelivery(
  id: string,
  signal: ControlSignal,
  projection: CrStateProjection,
  captured: boolean,
): Promise<void> {
  // Pause/Cancel can stop an unresponsive execution; releasing work still needs replay.
  if (signal === 'resume') await assertWorkflowCanAct(id, workflowIdFor(id));
  // Health is an await: recheck the exact authority after it, before any durable side effect.
  if (captured) await assertCapturedStillCurrent(id, projection);
}

// A grant keeps the failed list and gate counters; it releases only the park the person saw.
export async function grantGateBudget(
  id: string,
  request: GrantGateBudgetBody,
  by: string,
): Promise<{ workflowId: string }> {
  const projection = await getCrStateReader().read(id);
  if (projection === null) throw new CrNotControllableError(id, 'state-unavailable');
  const { state } = projection;
  const park = state.park;
  const expected = request.expected;
  if (
    state.generation !== expected.generation ||
    park?.id !== expected.parkId ||
    park.stepKey !== expected.stepKey ||
    park.cycle !== expected.cycle
  )
    throw new CrNotControllableError(id, 'park-changed');
  if (park.kind !== 'exhausted' || request.budget !== (park.exhaustedBudget ?? 'review'))
    throw new CrNotControllableError(id, 'wrong-exhausted-budget');
  const gate = state.gates[park.stepKey];
  const allowance = request.budget === 'review' ? gate?.roundAllowance : gate?.checkAllowance;
  if (allowance === undefined || !Number.isSafeInteger(allowance + request.rounds))
    throw new CrNotControllableError(id, 'invalid-round-grant');
  await assertWorkflowCanAct(id, workflowIdFor(id));
  // Repeated clicks on this park reuse a durable source even if its acknowledgement advances seq.
  const sourceId = sha256(JSON.stringify([id, request, by]));
  await requireCrInput({
    changeRequestId: id,
    projection,
    action: { kind: 'grant_rounds', budget: request.budget, rounds: request.rounds },
    source: { kind: 'control', id: `grant-${sourceId}` },
    data: { by },
  });
  return { workflowId: workflowIdFor(id) };
}

// How many times a CR-wide intent is refreshed onto a newer checkpoint of the same generation, and
// how long it waits for the checkpoint the refusal names to be projected.
const CR_WIDE_REFRESHES = 5;
const CHECKPOINT_WAIT_MS = 1000;
const CHECKPOINT_POLL_MS = 50;

// The projection at or past the checkpoint `seq` a refusal named, read for at most
// CHECKPOINT_WAIT_MS (the workflow writes its checkpoint just after it answers); null when it does
// not arrive or the generation moved on.
async function checkpointAt(
  changeRequestId: string,
  generation: number,
  seq: number,
): Promise<CrStateProjection | null> {
  const deadline = Date.now() + CHECKPOINT_WAIT_MS;
  for (;;) {
    const fresh = await getCrStateReader().read(changeRequestId);
    if (fresh?.generation !== generation) return null;
    if (fresh.seq >= seq) return fresh;
    if (Date.now() >= deadline) return null;
    await pause(CHECKPOINT_POLL_MS);
  }
}

async function requestCrWideControl(
  request: DeliverCrInput & { projection: CrStateProjection },
  by: string,
  context?: ActionAuditContext,
): Promise<void> {
  if (await resumeStoppedWorkflow(request, by, context)) return;
  let projection = request.projection;
  let receipt = await deliverCrInput(request);
  // These CR-wide intents release no park. A freshly visible ticket may precede the
  // checkpoint that records its park, and a run that just started (a redo's next generation) moves
  // through several checkpoints at once: refresh onto the checkpoint the stale envelope was
  // durably refused at, a bounded number of times. Answers/resumes retain their original park,
  // and a recovery generation is never crossed. Each new checkpoint gives the fresh intent a
  // distinct durable identity.
  for (
    let refreshes = 0;
    refreshes < CR_WIDE_REFRESHES &&
    !receipt.accepted &&
    request.source === undefined &&
    ['pause', 'unpause', 'cancel'].includes(request.action.kind) &&
    ['park_mismatch', 'position_mismatch'].includes(receipt.reason ?? '');
    refreshes += 1
  ) {
    const fresh = await checkpointAt(
      request.changeRequestId,
      projection.generation,
      Math.max(receipt.seq, projection.seq + 1),
    );
    if (fresh === null) break;
    projection = fresh;
    receipt = await deliverCrInput({ ...request, projection: fresh });
  }
  if (!receipt.accepted)
    throw new CrNotControllableError(request.changeRequestId, receipt.reason ?? 'input-refused');
}

// A hard pause stopped the execution. Resume uses the existing recovery owner to restart its
// current step, retaining completed work and fencing every write from the stopped generation.
async function resumeStoppedWorkflow(
  request: DeliverCrInput & { projection: CrStateProjection },
  by: string,
  context?: ActionAuditContext,
): Promise<boolean> {
  if (request.action.kind !== 'unpause') return false;
  const run = await getWorkflowEngine().describeRun(workflowIdFor(request.changeRequestId));
  if (run === null || ['running', 'continued_as_new', 'unknown'].includes(run.status)) return false;
  const stepKey = currentStepKey(request.projection.state);
  if (stepKey === null)
    throw new CrNotControllableError(request.changeRequestId, 'state-unavailable');
  const outcome = await getCrRecovery().redoFrom(request.changeRequestId, {
    stepKey,
    expectedRunId: run.runId,
    instructions: null,
    updateBase: false,
    previewToken: null,
    by: actorFromId(by),
    ...(context === undefined ? {} : { audit: context }),
  });
  if (outcome.status === 'refused')
    throw new CrNotControllableError(request.changeRequestId, outcome.says);
  const fresh = await getCrStateReader().read(request.changeRequestId);
  if (fresh === null)
    throw new CrNotControllableError(request.changeRequestId, 'state-unavailable');
  await requireCrInput({ ...request, projection: fresh });
  return true;
}

// Progress stays available while Temporal or its worker is unavailable. Health is a separate
// observation, with its own timestamp; it never substitutes another cursor for this checkpoint.
export interface WorkflowStatusResult {
  source: 'projection';
  workflowId: string | null;
  dbStatus: CrStatus;
  status: CrStateView;
  progress: {
    status: CrStatus;
    totalPhases: number;
    completedPhaseCount: number;
    cyclesUsedByStep: Record<string, number>;
  };
  generation: number;
  seq: number;
  updatedAt: string;
}

export async function workflowStatus(id: string): Promise<WorkflowStatusResult> {
  const view = await readCrStateView(id);
  if (view === null) throw notFound('ChangeRequest', id);
  return {
    source: 'projection',
    workflowId: view.state.lifecycle.kind === 'draft' ? null : workflowIdFor(id),
    dbStatus: view.status,
    status: view,
    progress: {
      status: view.status,
      totalPhases: view.totalPhases,
      completedPhaseCount: view.state.phases.filter((phase) => phase.status === 'completed').length,
      cyclesUsedByStep: Object.fromEntries(
        Object.entries(view.state.steps).map(([key, step]) => [key, step.cycle]),
      ),
    },
    generation: view.projection.generation,
    seq: view.projection.seq,
    updatedAt: view.projection.updatedAt,
  };
}

// ── How fresh the projection is (_plans/cr-assist-tool-limits.md, Phase 4) ──
//
// The projection is the source for every field `explain_cr` returns; the live workflow's own state
// (its `getState` query) is read beside it, only to say how far behind the projection is. The query
// has no timeout of its own and waits while no worker polls, so it races a timer: Temporal down
// never holds or breaks the read (progress stays available, as above). Nothing here imports the
// workflow code: the query is asked by its name.

// The longest the live read may take before the answer goes without it.
export const LIVE_STATE_TIMEOUT_MS = 2000;

export interface StatePosition {
  generation: number;
  seq: number;
}

export interface Freshness {
  projected: StatePosition | null;
  live: StatePosition | null;
  // The live state is further on `(generation, seq)` than the projection.
  behind: boolean;
  projectedAt: string | null;
  read: 'read' | 'unreadable' | 'none';
  // Why the live read failed; for the log and `says`, not the result.
  failure?: string;
}

// `a` is further than `b` on `(generation, seq)`: `seq` restarts when the generation changes.
function isFurther(a: StatePosition, b: StatePosition): boolean {
  return a.generation === b.generation ? a.seq > b.seq : a.generation > b.generation;
}

// The projection's position beside the live workflow's: `none` for a draft or a closed workflow
// (no `status`, or a terminal lifecycle), else the `getState` query under LIVE_STATE_TIMEOUT_MS.
export async function freshnessOf(
  id: string,
  status: WorkflowStatusResult | null,
  timeoutMs: number = LIVE_STATE_TIMEOUT_MS,
): Promise<Freshness> {
  const projected = status === null ? null : { generation: status.generation, seq: status.seq };
  const projectedAt = status?.updatedAt ?? null;
  const lifecycle = status?.status.state.lifecycle.kind;
  if (status?.workflowId == null || lifecycle === 'draft' || lifecycle === 'terminal') {
    return { projected, live: null, behind: false, projectedAt, read: 'none' };
  }
  try {
    const live = await withTimeout(
      getWorkflowEngine().query<StatePosition>(status.workflowId, 'getState'),
      timeoutMs,
    );
    const position = { generation: live.generation, seq: live.seq };
    return {
      projected,
      live: position,
      behind: projected !== null && isFurther(position, projected),
      projectedAt,
      read: 'read',
    };
  } catch (error) {
    crLogger(id).debug({ err: error }, 'explain_cr.live_state.unread');
    return {
      projected,
      live: null,
      behind: false,
      projectedAt,
      read: 'unreadable',
      failure:
        error instanceof TimeoutError
          ? `no answer in ${String(timeoutMs)} ms`
          : errorMessage(error),
    };
  }
}

// What `explain_cr` adds to its `says` about freshness (4.2): one sentence when the projection is
// behind on its generation, one when the generations differ, one when the live read failed.
export function freshnessSentences(freshness: Freshness): string[] {
  const { projected, live } = freshness;
  if (freshness.read === 'unreadable') {
    return [
      `The live workflow could not be read (${freshness.failure ?? 'it failed'}): how fresh this read is cannot be said.`,
    ];
  }
  if (projected === null || live === null) return [];
  if (projected.generation !== live.generation) {
    return [
      `The projection is on generation ${String(projected.generation)} and the live workflow on ${String(live.generation)}: a redo or restart is under way, so read again shortly.`,
    ];
  }
  if (freshness.behind) {
    return [
      `The projection is behind the live workflow (seq ${String(projected.seq)}, live ${String(live.seq)}): read again shortly for its latest.`,
    ];
  }
  return [];
}

// ── Operator redo ─────────────────────────────────────────────────────────
//
// "Go back to this step and run forward from there." A redo is the one redo
// (`CrRecovery.redoFrom`, _plans/one-redo-always-available.md): the open run is terminated, its
// running attempt waited for, and the next generation's run starts at that step, every step
// before it kept. It works on any started change request — running, parked, unable to replay,
// failed or cancelled — and is refused only when nothing can run or a step before it did not
// finish. It names the step by its key in the change request's state (`cr/<stepId>`,
// `phase:<phaseId>/<stepId>`), resolved here from the activity the person clicked against the
// definition the change request froze at its start. No input is sent to the workflow; the
// workflow still takes the old `redo` input for histories recorded before.

export interface RedoResult {
  workflowId: string;
  activityType: string;
  stepIndex: number;
  phaseId?: string;
  // The request written (9a): its number per change request.
  requestNumber: number;
  // A repeat (_plans/change-request-agent-interface.md 2.7): the execution's redo already made,
  // or the run the request named already replaced by its restart; nothing was done now. Absent
  // otherwise.
  reused?: true;
}

// The step an activity belongs to. A reviewer is not a step of its own — it
// runs INSIDE a gate cycle — so a redo of `design_review_l1` has to rewind to
// the gate that hosts it, producer and all. Matching only `kind: 'activity'`
// would silently find nothing for every reviewer in the pipeline, which is
// exactly the step people most want to redo. `implementation` names the phases
// step itself (9a "Redo the implementation").
export function findRedoStepIndex(
  steps: readonly WorkflowStepRow[],
  activityType: string,
): number | null {
  if (activityType === IMPLEMENTATION) {
    return steps.find((s) => s.kind === 'child_workflow')?.stepIndex ?? null;
  }
  const direct = steps.find((s) => s.kind === 'activity' && s.activityType === activityType);
  if (direct) return direct.stepIndex;
  const hosting = steps.find(
    (s) =>
      s.kind === 'gate_cycle' &&
      (s.config.producerActivityType === activityType ||
        s.config.validatorActivityTypes.includes(activityType)),
  );
  return hosting?.stepIndex ?? null;
}

// A redo `redoFrom` refused, or would refuse (the preview, a tool's call-time check): its code and
// its sentence. A 409 on the routes (`CR_NOT_CONTROLLABLE`), a refusal for a tool and the
// Dispatcher.
class RedoRefusedError extends CrNotControllableError {
  constructor(
    id: string,
    readonly code: RecoveryRefusal,
    says: string,
  ) {
    super(id, `${code}: ${says}`);
    this.name = 'RedoRefusedError';
  }
}

function refuseRedo(id: string, refusal: RedoRefusal): never {
  if (refusal.code === 'NOT_FOUND') throw notFound('ChangeRequest', id);
  throw new RedoRefusedError(id, refusal.code, refusal.says);
}

const TEMPORAL_UNREACHABLE: RedoRefusal = {
  code: 'TEMPORAL_UNREACHABLE',
  says: 'Temporal could not be asked; nothing was done.',
};
const NO_WORKFLOW: RedoRefusal = { code: 'STALE', says: 'Temporal has no workflow for it.' };

// The step `activityType` names in the frozen definition — a CR step, or with `phaseId` a step of
// that phase — as its state key; or NO_SUCH_STEP.
function redoStepOf(
  definition: RecordedDefinition,
  activityType: string,
  phaseId: string | undefined,
): { stepKey: string; stepIndex: number } | RedoRefusal {
  const steps = phaseId === undefined ? definition.cr.steps : definition.phase.steps;
  const stepIndex = findRedoStepIndex(steps, activityType);
  const step = stepIndex === null ? undefined : steps.find((s) => s.stepIndex === stepIndex);
  if (step !== undefined) {
    return {
      stepKey: stateStepKey({ phaseId: phaseId ?? null, stepId: step.id }),
      stepIndex: step.stepIndex,
    };
  }
  // Phase-internal activities (developer, code review, verification…) live in the PHASE
  // definition, one level down — say so; a bare refusal of a step the operator can see on
  // screen reads as a bug rather than a boundary.
  if (phaseId === undefined && findRedoStepIndex(definition.phase.steps, activityType) !== null) {
    return {
      code: 'NO_SUCH_STEP',
      says: `${activityType} is a step of a phase: pass phaseId to redo a phase's own step. Nothing was done.`,
    };
  }
  const where = phaseId === undefined ? '' : ' in its phases';
  return {
    code: 'NO_SUCH_STEP',
    says: `It has no step ${activityType}${where}; nothing was done.`,
  };
}

// The run the change request's workflow is on, or the refusal `redoFrom` answers without one.
async function currentRun(id: string): Promise<WorkflowRun> {
  let run: WorkflowRun | null;
  try {
    run = await getWorkflowEngine().describeRun(workflowIdFor(id));
  } catch (error) {
    crLogger(id, { op: 'redo' }).warn({ err: error }, 'cr.redo.temporal_describe_failed');
    return refuseRedo(id, TEMPORAL_UNREACHABLE);
  }
  return run ?? refuseRedo(id, NO_WORKFLOW);
}

// The change request a redo is asked of, refused at once when it never started: no state record,
// or a draft (`redoFrom` refuses both NOT_STARTED; asked first, a draft is not told that Temporal
// has no workflow for it).
async function startedCr(
  id: string,
): Promise<{ cr: ChangeRequest; projection: CrStateProjection }> {
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);
  const projection = await getCrStateReader().read(id);
  if (projection === null) {
    return refuseRedo(id, {
      code: 'NOT_STARTED',
      says: 'It has no state record: no workflow ever ran it. Nothing was done.',
    });
  }
  if (projection.state.lifecycle.kind === 'draft') {
    return refuseRedo(id, { code: 'NOT_STARTED', says: 'A draft: no workflow was ever started.' });
  }
  return { cr, projection };
}

interface ResolvedRedo {
  definition: RecordedDefinition;
  target: RedoTarget;
  // The run a redo would terminate and replace: what the page sends as `expectedRunId`.
  runId: string;
}

// What `redoFrom` would act on, or its refusal — acting on nothing: the change request started
// (`startedCr`), its workflow run, then `redoRefusalOf` (completed, no frozen definition, no such
// step, a step before it not finished, no worktree). The preview and every tool's call-time check
// go through here, so a preview is never shown for a redo that would be refused (plan 3.2). What
// only acting can tell — the run moved on (STALE), its attempt does not stop (BUSY) — the redo
// answers.
async function resolveRedo(
  id: string,
  activityType: string,
  phaseId: string | undefined,
): Promise<ResolvedRedo> {
  const { cr, projection } = await startedCr(id);
  const run = await currentRun(id);
  const definition = await getChangeRequestService().readDefinition(id);
  const step = definition === null ? null : redoStepOf(definition, activityType, phaseId);
  const stepKey = step === null || isRedoRefusal(step) ? '' : step.stepKey;
  const found = await redoRefusalOf(cr, projection.state, definition, stepKey);
  if (isRedoRefusal(found)) {
    // An activity that names no step says why in its own words.
    return refuseRedo(
      id,
      found.code === 'NO_SUCH_STEP' && step !== null && isRedoRefusal(step) ? step : found,
    );
  }
  if (definition === null) throw new Error('redoRefusalOf passed a redo with no definition');
  return { definition, target: found.target, runId: run.runId };
}

// What a redo would replace (9a "What a redo replaces: the preview"), with the run it would
// replace (`runId`, the page's `expectedRunId`). Origin is fetched first, briefly, so "main is N
// ahead" is today's answer. Refused as the redo would be (`resolveRedo`).
// `fetch: false` reads the branches as this box has them (the next-actions offers read it on every
// view, `features/next-actions/park-adapters.ts`).
export async function redoPreview(
  id: string,
  activityType: string,
  phaseId: string | undefined,
  { fetch = true }: { fetch?: boolean } = {},
): Promise<RedoPreviewView> {
  const { definition, target, runId } = await resolveRedo(id, activityType, phaseId);
  const preview = await readRedoPreview(id, definition, target, { fetch });
  return { ...preview, runId };
}

function redoRequestView(row: RedoRequest): RedoRequestView {
  const by = actorFromId(row.requestedBy);
  const replaces = redoPreviewSchema.safeParse(row.replaces);
  return {
    id: row.id,
    number: row.number,
    label: row.label,
    phaseId: row.phaseId,
    instructions: row.instructions,
    updateBase: row.updateBase,
    // "<person> via chat" for a person through a model (11-rogo-toolsets).
    requestedBy: { kind: by.kind, name: actorName(by) },
    requestedAt: row.requestedAt.toISOString(),
    headBefore: row.headBefore,
    resetTo: row.resetTo,
    baseAfter: row.baseAfter,
    conflict: row.conflict,
    phasesSupersededAt: row.phasesSupersededAt?.toISOString() ?? null,
    appliedAt: row.appliedAt?.toISOString() ?? null,
    outcome: row.outcome,
    reason: row.reason,
    replaces: replaces.success ? replaces.data : null,
  };
}

// The change request's redo requests, newest first, for its page's activity history (9a
// "Screens"). A draft or a closed change request answers what it has: none, or its past.
export async function redoRequestsOf(id: string): Promise<RedoRequestView[]> {
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);
  const rows = await getRedoRequests().list(id);
  return rows.toReversed().map((row) => redoRequestView(row));
}

// The run an internal caller's redo (a tool, the Dispatcher) names as `expectedRunId`: the run the
// change request's workflow is on now — or, when the act's execution already made its redo and the
// run now is the one that redo started (its generation is the state's, its request applied), the
// run it replaced, so the repeat answers `reused` instead of redoing again. A redo the execution
// filed and did not finish (stopped before its run started) names the run it is still on, and
// `redoFrom` finishes it.
async function expectedRunOf(id: string, executionId: string | null): Promise<string> {
  const run = await currentRun(id);
  if (executionId === null || run.restartOf === null) return run.runId;
  const filed = await getRedoRequests().findByExecutionId(executionId);
  if (filed?.changeRequestId !== id || filed.appliedAt === null) return run.runId;
  const projection = await getCrStateReader().read(id);
  const started = projection !== null && (run.generation ?? 0) === projection.generation;
  return started ? run.restartOf : run.runId;
}

// What a redo is asked with: the route's body. An internal caller leaves `expectedRunId` out, and
// the run the change request is on is read for it (`expectedRunOf`).
type RedoInput = Omit<RedoBody, 'expectedRunId'> & { expectedRunId?: string };

// `input.activityType` is the activity the person clicked, or `implementation`
// for the whole build.
//
// `context` is the agent interface's act (_plans/change-request-agent-interface.md 2.7): its
// execution id goes onto the request row, and the act onto the `cr.redo_requested` line (both
// `redoFrom`'s). A repeat of that execution answers the redo it made, `reused`, with nothing done
// again.
export async function redoFromStep(
  id: string,
  input: RedoInput,
  by: RecordedActor,
  context?: ActionAuditContext,
): Promise<RedoResult> {
  const { projection: before } = await startedCr(id);
  const definition = await getChangeRequestService().readDefinition(id);
  if (definition === null) {
    return refuseRedo(id, {
      code: 'NO_DEFINITION',
      says: 'It has no recorded definition to run again; nothing was done.',
    });
  }
  const step = redoStepOf(definition, input.activityType, input.phaseId);
  if (isRedoRefusal(step)) return refuseRedo(id, step);
  const expectedRunId =
    input.expectedRunId ?? (await expectedRunOf(id, context?.executionId ?? null));
  // A person's redo at a park, as its decision's label: the step they went back to (4.3). Labelled
  // as they act — the redo moves the change request into its next generation, where the park is
  // gone.
  await labelParkAction(
    id,
    statusOf(before.state),
    { kind: 'redo', stepIndex: step.stepIndex, phaseId: input.phaseId ?? null },
    actorId(by),
  );
  const instructions = input.instructions?.trim() ?? '';
  const outcome = await getCrRecovery().redoFrom(id, {
    stepKey: step.stepKey,
    expectedRunId,
    instructions: instructions === '' ? null : instructions,
    updateBase: input.updateBase === true,
    currentDefinition: input.currentDefinition === true,
    previewToken: input.previewToken ?? null,
    by,
    ...(context !== undefined && { audit: context }),
  });
  if (outcome.status === 'refused') return refuseRedo(id, outcome);
  const requestNumber =
    outcome.effects.restarted?.redoRequestNumber ?? (await latestRedoNumber(id));
  crLogger(id).info(
    {
      activityType: input.activityType,
      stepKey: step.stepKey,
      requestNumber,
      status: outcome.status,
      runId: outcome.effects.restarted?.runId ?? null,
    },
    outcome.status === 'reused' ? 'cr.redo.reused' : 'cr.redo.restarted',
  );
  return {
    workflowId: workflowIdFor(id),
    activityType: input.activityType,
    stepIndex: step.stepIndex,
    ...(input.phaseId !== undefined && { phaseId: input.phaseId }),
    requestNumber,
    ...(outcome.status === 'reused' && { reused: true as const }),
  };
}

// A repeat whose redo request `redoFrom` could not name (the run it named already replaced by its
// restart, under no execution id): the change request's newest.
async function latestRedoNumber(id: string): Promise<number> {
  const requests = await getRedoRequests().list(id);
  const newest = requests.at(-1);
  if (newest === undefined) throw new Error(`redo of ${id} answered without a redo request`);
  return newest.number;
}
