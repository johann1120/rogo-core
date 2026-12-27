import { doerFlowOf } from '../../../core/doer-flows/shared/registry.js';
import type { StepParkOutcome } from '../../../core/domain/step-park-outcome.js';
import { responsesIn } from '../../../core/review-protocol/finding-responses.js';
import {
  contestedFindings,
  findingToDecide,
} from '../../../core/review-protocol/finding-routing.js';
import { isReviewRevision } from '../../../core/structured-contract/review-revision.js';
// Dispatch helpers shared between the CR + Phase interpreters. Both
// workflows import `runActivity`, `runGateCycle`, `inferVerdict`. No port
// lookups, no Prisma, no clock calls — everything that touches the outside
// world goes through the supplied activity-function proxies. A validator's
// record is read through the contract reader (`readReviewerVerdict` from
// `@rogo/api-schemas`; its payloads through `verdictPayloadsOf`), never by key
// (plan-review-on-the-shared-doer-reviewer-base 6.2): on every record it reads
// what the keys read, so a recorded history replays as it did.

import { type CrEvidenceRef, type CrStepKey, readReviewerVerdict } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import * as wf from '@temporalio/workflow';
import { describeTemporalFailure } from '../../../../shared/infrastructure/temporal/describe-temporal-failure.js';
import type {
  Panel,
  PanelExecution,
  PanelResolution,
} from '../../../core/domain/activity-panel.js';
import type { AssuranceLevel, ResolvedAssurance } from '../../../core/domain/assurance-level.js';
import {
  hoistedAssuranceLevel,
  raiseAssurance,
  resolveAssurance,
} from '../../../core/domain/assurance-level.js';
import {
  COMPLETION_REASON_ROUTING_PATCH,
  type CompletionGateHandoff,
  completionGateHandoffOf,
  supersededVerification,
  usesVerificationReceipt,
  type VerificationRefresh,
  verificationRefreshOf,
} from '../../../core/domain/completion-action-routing.js';
import {
  assessFalseSuccess,
  evidenceCountOf,
  type ValidatorOutcome,
} from '../../../core/domain/false-success-guard.js';
import { validatorRoleOf } from '../../../core/domain/gate-validator-role.js';
import type { IndependenceDemand } from '../../../core/domain/independence.js';
import {
  type InterruptedCall,
  interruptionMessage,
  interruptionOf,
} from '../../../core/domain/interruption.js';
import { parametersAtDepth } from '../../../core/domain/step-depth.js';
import {
  projectReviseOutputs,
  projectStepOutput,
} from '../../../core/domain/step-output-projection.js';
import type {
  GateCycleStepConfig,
  StepExecutionResult,
  StepFailure,
  StepInterruption,
  StepInterruptionCause,
  StepSteppedIn,
  WorkflowStepRow,
} from '../../../core/domain/workflow.js';
import { l1MaxCyclesOf } from '../../../core/pipeline/gate-settings.js';
import { closedRowsIn } from '../../../core/review-protocol/closed-row-read.js';
import {
  convergenceDecisionOf,
  fixesOfDelivery,
  type RoundProgress,
  renderConvergenceQuestion,
  roundProgressOf,
} from '../../../core/review-protocol/convergence.js';
import { DesignCorrectionRefusedError } from '../../../core/review-protocol/design-correction.js';
import type { FailedEntry, RoundVerdict } from '../../../core/review-protocol/failed-list.js';
import {
  failedListField,
  failedListOfRound,
  verdictPayloadsOf,
} from '../../../core/review-protocol/failed-list.js';
import { outstandingFindings } from '../../../core/review-protocol/finding-decisions.js';
import {
  type GateBudget,
  GateBudgetExhausted,
  type GateBudgetView,
  type GateResumeAt,
} from '../../../core/state/gate-accounting.js';

import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
  PublishEventInput,
  ResolvePanelsFnInput,
  ResolvePanelsFnResult,
} from '../activities/index.js';

import type {
  GateCursor,
  GateCursorSlot,
  GateMemory,
  PanelMembersRun,
  RawExecuteResult,
} from './gate-cursor.js';
import { boundedText, workflowLog } from './workflow-log.js';
import {
  type CarriedMember,
  RecordedActivityFailure,
  RedoRequested,
  SessionCapped,
} from './workflow-state.js';

export interface ActivityContextLike {
  correlationId: string;
  changeRequestId: string;
  currentPhaseId: string | null;
  // Durable results of the steps already run. The interpreter derives the
  // workflow-told facts (below) from these — never from a clock, a port or a
  // file on disk — so an activity's inputs stay a pure function of history.
  stepResults?: Map<number, StepExecutionResult>;
  // The level the CR workflow had already resolved when it entered this
  // phase, pre-encoded as a hoist so the resolver folds it like any other
  // output. A phase gate cannot see the CR's step results at all — its
  // `stepResults` is the phase's own map — so without this the design
  // triage's level would never reach the code review. A plain step reads it
  // too, for the level its panel resolves at (`plainStepAssurance`).
  inheritedAssurance?: Record<string, unknown> | null;
  // The panel members a plain step's last attempt delivered, by the row's `stepIndex`, kept
  // across its park (_plans/mvp-rework/09-design-panel.md, "Workflow"): the next attempt runs only
  // the members without one. Plain workflow state, no command. Absent (a phase, a test): nothing
  // is kept, every attempt runs every member.
  panelCarry?: Map<number, readonly CarriedMember[]>;
  // v9's only gate/panel memory owner. Payload caches are immutable evidence loaded by
  // the runtime; cursor mutations are committed before scheduling another command.
  findingProtocol?: () => boolean;
  durableGate?: {
    read(): Promise<GateCursor | null>;
    write(
      cursor: GateCursor,
      outcome?: 'open' | 'passed' | 'exhausted',
      rejectedLocalCheckCycle?: number,
      forgetDecisions?: readonly string[],
    ): Promise<void>;
    budget(): GateBudgetView | null;
    configureBudget(
      reviewBase: number,
      checkBase?: number,
      findingProtocol?: 2,
    ): Promise<GateBudgetView>;
    reserveReview(physicalCycle: number): Promise<GateBudgetView>;
    reviewScheduled(physicalCycle: number): void;
    retireUnusedReviewReservation(physicalCycle: number): Promise<void>;
    exhaust(budget: GateBudget, resumeAt: GateResumeAt): Promise<void>;
  };
  rejectedDesignRound?: (cycle: number, rejected: RoundVerdict[]) => Promise<void>;
  // The convergence rule's workflow seams (verified-review-cycle 8.2): its marker, asked only where
  // the rule would ask the person (`wf.patched(GATE_CONVERGENCE_PATCH)` in the workflow — never
  // `v9Patch`, which answers true and records nothing), and the read of the two checkpoints' text
  // (an activity). Absent — a gate driven outside a workflow, a test — the rule never asks.
  convergence?: GateConvergenceDeps;
  resumedPark?: GateResumedParkDeps;
  durablePanel?: {
    read(activityType: string, cycle: number): readonly CarriedMember[];
    write(activityType: string, cycle: number, seats: readonly CarriedMember[]): void;
  };
  // Facts the workflow tells this one step beyond what its row states, over the row's parameters:
  // `cr_closer`'s `integration`, the decision the workflow kept from `integration_review`'s raw
  // result (v9's `executePlain`). Absent: the row's parameters alone.
  toldParameters?: Record<string, unknown>;
}

export interface GateConvergenceDeps {
  patched(): boolean;
  // `wf.patched(GATE_RUNS_TO_MAX_PATCH)`: true in a history that takes it — the gate never asks on
  // convergence and revises up to its round budget. Absent: the rule asks as before.
  runsToMax?(): boolean;
  // The per-part diff ending at the doer delivery `recordId` (checkpoint N+1), bounded; or why it
  // could not be read.
  checkpoints(recordId: string): Promise<{ text: string } | { unavailable: string }>;
}

// The marker for the convergence rule (verified-review-cycle 8.2, 8.3). A history that takes it
// stops a gate whose revise loop is not converging — after a real fix attempt, as many concerns
// raised as fixed, or a concern raised again after the revise claimed to fix it — and asks the
// person instead of sending another revise. Asked only on a round where the rule would ask, so a
// history in which it never fires records no marker; one recorded before it revises as it did.
export const GATE_CONVERGENCE_PATCH = 'gate-convergence-ask';
// The convergence ask retired (prod nexus-pipeline CR-3, 2026-11-16): the rule compares counts —
// one finding fixed and one narrower one raised read as "not converging" — and parked work that
// was moving. A history that takes this marker never asks: the gate revises until the reviewers
// approve or its round budget runs out (the budget's own park asks the person then). Asked first,
// and only where the rule would ask, so a history recorded before it (one that asked, or one that
// revised before the ask existed) replays as it ran. Never delete either marker.
export const GATE_RUNS_TO_MAX_PATCH = 'gate-convergence-runs-to-max';
export const GATE_RESUME_REASKS_PATCH = 'gate-resume-reruns-rejected';
export interface GateResumedParkDeps {
  reasksChecks(): boolean;
}
export { COMPLETION_REASON_ROUTING_PATCH } from '../../../core/domain/completion-action-routing.js';

export interface GateDispatchIntent {
  kind: 'reviewer' | 'check' | 'producer';
  gateStepKey?: CrStepKey;
  physicalCycle: number;
}
export type ExecuteFn = (
  input: ExecuteActivityFnInput,
  intent?: GateDispatchIntent,
) => Promise<ExecuteActivityFnResult>;
// The workflow stamps the deterministic `eventId`; step code never sees it.
type PublishFn = (input: Omit<PublishEventInput, 'eventId'>) => Promise<void>;

// Phase 9b — bridges the interpreter to the native human-verdict wait. For a
// human/interactive assignee the notify activity still runs (announces the
// task), but the STEP RESULT comes from `awaitVerdict`, which parks the
// workflow on `wf.condition` until the resolve signal delivers the verdict.
// Implemented by the CR + phase workflow files (they hold the state + the
// transition fns); shared-steps just calls it.
export interface VerdictResult {
  parkOutcome?: StepExecutionResult['parkOutcome'];
  status: StepExecutionResult['status'];
  outputData: Record<string, unknown> | null;
  errorMessage?: string;
  sourceRef?: CrEvidenceRef;
}
export interface HumanStepResolver {
  // Unbounded: a verdict, a redo (throws RedoRequested), a spent session cap
  // (throws SessionCapped) or a cancel ends it.
  awaitVerdict(activityType: string, ticketId?: string): Promise<VerdictResult>;
  // Clear stored verdicts for a gate's validators so a producer-revise cycle
  // re-requests every human reviewer (otherwise a stale approval would stick).
  clearVerdicts(activityTypes: readonly string[]): void;
  // A run asked the person (_plans/mvp-rework/05-asking-the-person.md): waits for the answer to
  // that ask on its step key; a redo throws RedoRequested. Asks its marker first. Absent: no step
  // may ask, and one that does fails non-retryably.
  awaitAnswer?(stepKey: string, askId: string): Promise<void>;
}

// The same activity called again — for a run that asked the person, with `answerTo` the ask it
// answers. Built by each call site from its own input, so a validator's re-run keeps its step id,
// cycle, independence and carried comments.
type Again = (extra: { answerTo: string }) => Promise<ExecuteActivityFnResult>;

// A run that asked the person (05): the step waits on its slot for the answer, then the activity
// runs again with it — as many times as the run asks, which the frozen cap bounds. The step's
// records name the asking attempts too.
async function settleAsks(
  first: ExecuteActivityFnResult,
  human: HumanStepResolver,
  again: Again | undefined,
): Promise<{ executed: ExecuteActivityFnResult; asked: string[] }> {
  let executed = first;
  const asked: string[] = [];
  while (executed.result.status === 'waiting' && executed.result.waiting?.ask !== undefined) {
    const { slot, ask } = executed.result.waiting;
    if (human.awaitAnswer === undefined || again === undefined) {
      throw new wf.ApplicationFailure(
        'a step asked the person where it cannot wait',
        'NonRetryable',
      );
    }
    asked.push(executed.activityRecordId);
    await human.awaitAnswer(slot.stepKey, ask.askId);
    executed = await again({ answerTo: ask.askId });
  }
  return { executed, asked };
}

// An interrupted call's field, spread onto a result only when there is one.
function interruptedField(interrupted: StepInterruption | undefined): {
  interrupted?: StepInterruption;
} {
  return interrupted === undefined ? {} : { interrupted };
}

// A stepped-in call's field (04-join-any-session), spread onto a result only when there is one.
function steppedInField(steppedIn: StepSteppedIn | undefined): { steppedIn?: StepSteppedIn } {
  return steppedIn === undefined ? {} : { steppedIn };
}

// A failed call's kind (failure-logging-and-diagnosis 2.2), spread onto a result only when there
// is one.
function failureField(result: {
  failure?: StepFailure;
  parkOutcome?: StepExecutionResult['parkOutcome'];
}): Pick<StepExecutionResult, 'failure' | 'parkOutcome'> {
  return {
    ...(result.failure !== undefined && { failure: result.failure }),
    ...(result.parkOutcome !== undefined && { parkOutcome: result.parkOutcome }),
  };
}

function continuationStopField(result: {
  budgetContinuationStop?: StepExecutionResult['budgetContinuationStop'];
}): Pick<StepExecutionResult, 'budgetContinuationStop'> {
  return result.budgetContinuationStop === undefined
    ? {}
    : { budgetContinuationStop: result.budgetContinuationStop };
}

function executedParkOutcome(executed: ExecuteActivityFnResult): StepParkOutcome {
  const { result, interrupted } = executed;
  if (result.parkOutcome !== undefined) return result.parkOutcome;
  if (interrupted !== undefined)
    return { kind: 'failure', reason: 'interrupted', code: interrupted.cause };
  if (result.steppedIn !== undefined) return { kind: 'stepped_in' };
  if (result.budgetContinuationStop !== undefined)
    return {
      kind: 'failure',
      reason:
        result.budgetContinuationStop.kind === 'ownership' ? 'ownership' : 'continuation_limit',
    };
  return { kind: 'failure', reason: result.status === 'failed' ? 'crash' : 'unknown' };
}

function baseCheckParkReason(
  failure: 'conflict' | 'unchecked' | undefined,
): 'base_conflict' | 'base_unchecked' | 'crash' {
  if (failure === 'conflict') return 'base_conflict';
  return failure === 'unchecked' ? 'base_unchecked' : 'crash';
}

function exhaustedParkOutcome(noVerdict: string | null, budget: GateBudget): StepParkOutcome {
  if (noVerdict !== null) return { kind: 'failure', reason: 'no_verdict' };
  if (budget === 'checks') return { kind: 'failure', reason: 'checks_exhausted' };
  return { kind: 'review_verdict', reason: 'exhausted' };
}

// The step result an executed activity yields — exhaustive on the status
// (Phase 10). `waiting` is the ONLY way a human step starts: the executor
// announced the task and named the slot; the workflow awaits that slot's
// verdict, which becomes the result. A waiting result without a slot is a
// contract violation and fails the task rather than advancing past a person.
async function settle(
  first: ExecuteActivityFnResult,
  human: HumanStepResolver,
  again?: Again,
): Promise<RawExecuteResult> {
  const { executed, asked } = await settleAsks(first, human, again);
  const askedField = asked.length === 0 ? {} : { askedRecordIds: asked };
  const { activityRecordId, result } = executed;
  switch (result.status) {
    case 'waiting': {
      if (result.waiting === undefined) {
        throw new wf.ApplicationFailure(
          'waiting result names no ticket/slot (AgentResult.waiting)',
          'NonRetryable',
        );
      }
      const verdict = await human.awaitVerdict(
        result.waiting.slot.activityType,
        result.waiting.ticketId,
      );
      return {
        status: verdict.status,
        activityRecordId,
        outputData: verdict.outputData,
        errorMessage: verdict.errorMessage ?? null,
        byPerson: true,
        ...(verdict.sourceRef !== undefined && { sourceRef: verdict.sourceRef }),
        ...(verdict.parkOutcome === undefined ? {} : { parkOutcome: verdict.parkOutcome }),
        ...askedField,
      };
    }
    case 'success':
    case 'failed':
    case 'blocked': {
      return {
        status: result.status,
        ...(result.status !== 'success' && {
          parkOutcome: executedParkOutcome(executed),
        }),
        activityRecordId,
        // Past the Temporal payload boundary outputData is plain JSON — the
        // workflow reads keys, never the typed union.
        outputData: result.outputData as unknown as Record<string, unknown> | null,
        errorMessage: result.errorMessage ?? null,
        // The worker shut down under the run (01-session-resume, Decision 7).
        ...interruptedField(executed.interrupted),
        // A person stepped into the run (04-join-any-session): only a blocked result names one.
        ...steppedInField(result.status === 'blocked' ? result.steppedIn : undefined),
        ...continuationStopField(result),
        ...askedField,
      };
    }
    default: {
      return result.status satisfies never;
    }
  }
}

// `patched` and `panels` are optional and trailing: without a patch check the
// step never asks a marker, so it runs its one agent exactly as it always has.
export async function runActivity(
  state: ActivityContextLike,
  step: Extract<WorkflowStepRow, { kind: 'activity' }>,
  executeActivityFn: ExecuteFn,
  human: HumanStepResolver,
  patched?: PatchCheck,
  panels: PanelDeps = {},
): Promise<StepExecutionResult> {
  try {
    // Told, never sniffed (design-stage req §12): the only facts an activity
    // is given are the ones its step states outright. Nothing is derived from
    // earlier outputs — a design that failed to write and a design that never
    // ran look identical from there, and they mean opposite things. What a row
    // states for the triage's depth is still the row speaking (design-levels-
    // adoption 9.2: the planner told no detailed design ran at `minimal`), read
    // off the triage's recorded output — never a guess at what ran.
    // The second told fact derived from an earlier step is `cr_closer`'s
    // `integration` (`toldParameters`): the decision the workflow kept from
    // integration_review's raw result. It is the workflow's to tell because the
    // workflow alone holds that result whole — byPerson included — when the
    // verdict arrives; the activity record the closer would otherwise sniff is a
    // read model projected after the signal (closer-lands-on-workflow-verdict).
    const parameters = {
      ...parametersAtDepth(step, (index) => state.stepResults?.get(index)?.outputData),
      ...state.toldParameters,
    };
    const asPanel =
      patched === undefined
        ? null
        : await runActivityAsPanel(state, step, executeActivityFn, human, {
            patched,
            panels,
            parameters,
          });
    if (asPanel !== null) return asPanel;
    const callInput: ExecuteActivityFnInput = {
      correlationId: state.correlationId,
      activityType: step.activityType,
      changeRequestId: state.changeRequestId,
      stepId: step.id,
      ...(state.currentPhaseId !== null && { phaseId: state.currentPhaseId }),
      ...(Object.keys(parameters).length > 0 && { parameters }),
    };
    const settled = await settle(await executeActivityFn(callInput), human, ({ answerTo }) =>
      executeActivityFn({ ...callInput, answerTo }),
    );
    return {
      status: settled.status,
      activityRecordIds: [
        ...(settled.askedRecordIds ?? []),
        ...(settled.activityRecordId === null ? [] : [settled.activityRecordId]),
      ],
      outputData: settled.outputData,
      ...failureField(settled),
      ...(settled.errorMessage !== null && { errorMessage: settled.errorMessage }),
      ...interruptedField(settled.interrupted),
      ...steppedInField(settled.steppedIn),
      ...continuationStopField(settled),
      ...failedRecordsField(settled),
      ...(settled.byPerson === true && { byPerson: true }),
    };
  } catch (error) {
    // Cancellation is not a step failure: let it unwind to handleTerminal
    // (architecture-review Phase 5). A redo is not one either: it unwinds to
    // the step loop (Phase 9), and so does a spent session cap (Phase 10).
    // Everything else parks the step — as interrupted when the worker went away
    // under the run (01-session-resume, Decision 7).
    if (unwinds(error)) throw error;
    const failed = failedCall(error, {
      stepId: step.id,
      ...(state.currentPhaseId !== null && { phaseId: state.currentPhaseId }),
      activityType: step.activityType,
      correlationId: state.correlationId,
      changeRequestId: state.changeRequestId,
    });
    return {
      status: 'failed',
      activityRecordIds: failed.activityRecordId === null ? [] : [failed.activityRecordId],
      ...(failed.activityRecordId !== null && { failedRecordIds: [failed.activityRecordId] }),
      outputData: null,
      errorMessage: failed.errorMessage,
      ...failureField(failed),
      ...interruptedField(failed.interrupted),
      ...(failed.baseCheckFailure !== undefined && { baseCheckFailure: failed.baseCheckFailure }),
    };
  }
}

// A plain step run by a panel (review-panels 4.4), or null when it runs its
// one agent. Only a type in a frozen panel-capable set asks its marker, and no
// default step table holds one as a plain step today — so every recorded
// history of a plain step, and every one recorded from now on, replays
// untouched.
async function runActivityAsPanel(
  state: ActivityContextLike,
  step: Extract<WorkflowStepRow, { kind: 'activity' }>,
  executeActivityFn: ExecuteFn,
  human: HumanStepResolver,
  with_: { patched: PatchCheck; panels: PanelDeps; parameters: Record<string, unknown> },
): Promise<StepExecutionResult | null> {
  const { patched, panels, parameters } = with_;
  const eligible = panelTypes([step.activityType], patched, panels);
  if (eligible.length === 0) return null;
  const level = plainStepAssurance(state);
  const resolutions = await resolvePanelsFor(state, eligible, level, panels);
  const resolution = resolutions.get(step.activityType);
  if (resolution === undefined || resolution.kind === 'single') return null;
  // The members its last attempt delivered, when it parked (09): the panel runs only the rest.
  const carry = state.panelCarry;
  const made = await callStep(
    state,
    executeActivityFn,
    human,
    {
      activityType: step.activityType,
      ...(Object.keys(parameters).length > 0 && { parameters }),
    },
    // Its own step id, and cycle 1: a plain step has no gate cycles. Never the
    // gate state the last gate left on `state` (`currentStepId`, …). Its one
    // call is a round of its own.
    { stepId: step.id, cycle: 1, level, round: newRound() },
    resolution,
    panels,
    state.durablePanel?.read(step.activityType, 1) ?? carry?.get(step.stepIndex),
  );
  // Written here, before either park (the generic one, and a stepped-in consolidator's), so every
  // park keeps what its members delivered; a success has nothing left to keep. A failed or
  // interrupted member is never kept: it runs again.
  if (carry !== undefined && resolution.kind === 'panel') {
    if (made.result.status === 'success') carry.delete(step.stepIndex);
    else carry.set(step.stepIndex, made.kept);
  }
  state.durablePanel?.write(step.activityType, 1, made.kept);
  return {
    status: made.result.status,
    // The consolidator's records alone: the members' never stand for the step
    // (review-panels 4.5). A consolidator that asked the person (05) names its asking
    // attempts too, as a single doer's step does.
    activityRecordIds: [
      ...(made.result.askedRecordIds ?? []),
      ...(made.result.activityRecordId === null ? [] : [made.result.activityRecordId]),
    ],
    outputData: made.result.outputData,
    ...(made.result.errorMessage !== null && { errorMessage: made.result.errorMessage }),
    ...failureField(made.result),
    ...interruptedField(made.result.interrupted),
    // A stepped-in consolidator: the panel's step parks stepped in.
    ...steppedInField(made.result.steppedIn),
    ...continuationStopField(made.result),
    ...failedRecordsField(made.result),
  };
}

// The reason an operator reads on a parked step. Temporal wraps an activity's
// error in ActivityFailure("Activity task failed") whose `cause` chain ends in
// the real message — that innermost one is the reason (describeTemporalFailure).
export function failureMessage(error: unknown): string {
  return describeTemporalFailure(error).message;
}

// Whether an activity call's failure is an interruption, and of which kind
// (_plans/mvp-rework/01-session-resume.md, Decision 7): a heartbeat timeout is a
// hard death of the worker under the run, and an `ApplicationFailure` of type
// `WorkerShutdown` is how Temporal's core reports an attempt the shutting-down
// worker did not finish in time (or a step that is no agent). A start-to-close
// timeout is the step's ceiling — a failure, never an interruption.
export function interruptionCauseOf(error: unknown): StepInterruptionCause | null {
  if (error instanceof RecordedActivityFailure) return interruptionCauseOf(error.cause);
  if (!(error instanceof wf.ActivityFailure)) return null;
  const cause = error.cause;
  if (cause instanceof wf.TimeoutFailure && cause.timeoutType === 'HEARTBEAT') return 'heartbeat';
  if (cause instanceof wf.ApplicationFailure && cause.type === 'WorkerShutdown') {
    return 'worker_shutdown';
  }
  return null;
}

// A failed activity call as the step reads it: its reason, and the
// interruption when it was one — named for the seat the call ran in.
//
// The reason's text is exactly what it always was — decision code reads its leading words
// (`parkKind`, the in-flight rules, park triage) — and `failure` says the rest
// (failure-logging-and-diagnosis 2.2): the type, timeout type, retryability, the step's activity
// type, and for an interruption the underlying text its fixed message drops.
function failedCall(
  error: unknown,
  call: InterruptedCall & { correlationId?: string; changeRequestId?: string },
): {
  activityRecordId: string | null;
  errorMessage: string;
  interrupted?: StepInterruption;
  baseCheckFailure?: NonNullable<StepExecutionResult['baseCheckFailure']>;
  failure: StepFailure;
  parkOutcome: NonNullable<StepExecutionResult['parkOutcome']>;
} {
  const activityRecordId = error instanceof RecordedActivityFailure ? error.activityRecordId : null;
  const cause = interruptionCauseOf(error);
  const described = describeTemporalFailure(error);
  const errorMessage = cause === null ? described.message : interruptionMessage(cause);
  const failure = stepFailureOf(described, call.activityType, errorMessage);
  workflowLog('warn', 'step.call.failed', {
    ...described,
    stepActivityType: call.activityType,
    stepId: call.stepId ?? null,
    phaseId: call.phaseId ?? null,
    ...(call.panel !== undefined && { panelRole: call.panel.role, agentId: call.panel.agentId }),
    ...(call.panel?.role === 'member' && { memberKey: call.panel.key }),
    ...(cause !== null && { interruption: cause }),
    ...(activityRecordId !== null && { activityRecordId }),
    ...(call.correlationId !== undefined && { correlationId: call.correlationId }),
    ...(call.changeRequestId !== undefined && { changeRequestId: call.changeRequestId }),
  });
  if (cause === null) {
    const baseCheckFailure = baseCheckFailureOf(error);
    return {
      activityRecordId,
      errorMessage,
      ...(baseCheckFailure !== undefined && { baseCheckFailure }),
      failure,
      parkOutcome: {
        kind: 'failure',
        reason: baseCheckParkReason(baseCheckFailure),
      },
    };
  }
  return {
    activityRecordId,
    errorMessage,
    interrupted: interruptionOf(cause, call),
    failure,
    parkOutcome: { kind: 'failure', reason: 'interrupted', code: cause },
  };
}

// The step's `failure` from Temporal's description: `message` only when the reason text is not
// already the underlying one (an interruption's fixed message).
export function stepFailureOf(
  described: ReturnType<typeof describeTemporalFailure>,
  activityType: string,
  reason: string,
): StepFailure {
  return {
    type: described.type,
    failureKind: described.failureKind,
    ...(described.timeoutType !== undefined && { timeoutType: described.timeoutType }),
    ...(described.nonRetryable !== undefined && { nonRetryable: described.nonRetryable }),
    ...(described.applicationType !== undefined && {
      applicationType: described.applicationType,
    }),
    activityType,
    ...(described.message !== reason && { message: described.message }),
  };
}

function baseCheckFailureOf(error: unknown): StepExecutionResult['baseCheckFailure'] {
  const failure = error instanceof RecordedActivityFailure ? error.cause : error;
  if (!(failure instanceof wf.ActivityFailure) || !(failure.cause instanceof wf.ApplicationFailure))
    return undefined;
  switch (failure.cause.type) {
    case 'BaseConflictError': {
      return 'conflict';
    }
    case 'BaseUncheckedError': {
      return 'unchecked';
    }
    default: {
      return undefined;
    }
  }
}

export function parkAttribution(result: StepExecutionResult) {
  return {
    activityType: result.failure?.activityType,
    recordIds:
      result.failedRecordIds ?? (result.failure === undefined ? result.activityRecordIds : []),
  };
}

function failedRecordsField(
  result: Pick<
    RawExecuteResult,
    'status' | 'activityRecordId' | 'failedRecordIds' | 'baseCheckFailure'
  >,
): {
  failedRecordIds?: string[];
  baseCheckFailure?: NonNullable<StepExecutionResult['baseCheckFailure']>;
} {
  const ids =
    result.failedRecordIds ??
    (result.status !== 'success' && result.activityRecordId !== null
      ? [result.activityRecordId]
      : []);
  return {
    ...(ids.length > 0 && { failedRecordIds: ids }),
    ...(result.baseCheckFailure !== undefined && { baseCheckFailure: result.baseCheckFailure }),
  };
}

// What one validator said in one gate cycle (review-gate-robustness Phase 1).
// `no_verdict`: its step did not succeed — it failed, timed out, never
// submitted, or its person abandoned it. That is not a rejection: nobody said
// "not like this", and there is nothing for the producer to act on. It is not
// an approval either.
export type GateVerdict = 'approved' | 'rejected' | 'no_verdict';

// Whether a workflow-version marker applies to this history: `wf.patched`
// inside a workflow. A dependency rather than a direct call, the way
// `HumanStepResolver` is, because `wf.patched` throws outside a workflow and
// the gate's tests drive `runGateCycle` directly.
export type PatchCheck = (patchId: string) => boolean;

// The marker for the three-way verdict. A history recorded before it reads a
// no-verdict as the rejection it was then — see `cycleVerdicts`.
const NO_VERDICT_PATCH = 'gate-no-verdict';

// The marker for verification before review (_plans/pipeline-efficiency.md
// #10). A history recorded before it ran a gate's verifiers and reviewers in
// one `Promise.all` — see `runValidators`.
const VERIFY_FIRST_PATCH = 'verify-before-review';
export const VERIFICATION_REFRESH_PATCH = 'verification-drift-refresh-v1';

export function inferVerdict(result: {
  status: StepExecutionResult['status'];
  outputData: Record<string, unknown> | null;
}): GateVerdict {
  if (result.status !== 'success') return 'no_verdict';
  // The decision part: `rejected` as stored, else (any other value, or none) an approval.
  const decision = readReviewerVerdict(result.outputData).decision;
  return decision === 'rejected' ? 'rejected' : 'approved';
}

// The cycle's verdicts. Only a cycle that HAS a no-verdict asks the patch
// check, so a history with none records no marker and replays untouched. One
// recorded before the marker (the check answers false) gets today's reading
// back — every no-verdict a rejection — before anything that decides a
// command sees it: the false-success guard, the approval, the producer's
// comments and the must-fix veto.
function cycleVerdicts(decisions: RawExecuteResult[], patched: PatchCheck): GateVerdict[] {
  const verdicts = decisions.map((decision) => inferVerdict(decision));
  if (!verdicts.includes('no_verdict') || patched(NO_VERDICT_PATCH)) return verdicts;
  return verdicts.map((v) => (v === 'no_verdict' ? 'rejected' : v));
}

// The reason a gate parks on its no-verdicts — "<validator> produced no
// verdict: <reason>", several joined with "; " — or null when the cycle had
// none. The reason is the step's own error: the timeout, the missing submit,
// the abandon. A panel that stopped on a member names it already ("<validator>
// panel member m2 produced no verdict: <reason>", review-panels 4.5).
function noVerdictReason(
  decisions: RawExecuteResult[],
  verdicts: GateVerdict[],
  validators: readonly string[],
): string | null {
  const reasons = decisions.flatMap((d, i) => {
    if (verdicts.at(i) !== 'no_verdict') return [];
    if (d.panelMember !== undefined && d.errorMessage !== null) return [d.errorMessage];
    return [
      `${validators.at(i) ?? ''} produced no verdict: ${d.errorMessage ?? 'no reason recorded'}`,
    ];
  });
  return reasons.length > 0 ? reasons.join('; ') : null;
}

interface GateCycleContext extends ActivityContextLike {
  findingAnswers?: GateMemory['findingAnswers'];
  cyclesUsedByStep?: Map<number, number>;
  // The gate step's id — every producer/validator call in the gate keys its
  // per-step output folder by this, so re-runs land in the same place.
  currentStepId?: string;
  // The gate round in flight (1-based). Validators run under cycle N; the
  // producer's revise turn runs under N+1 (its output feeds the next round).
  currentCycle?: number;
  // Where an interrupted gate stopped, until its re-entry takes it (`gate-cursor.ts`). The run's
  // one slot; absent outside a workflow, where a gate never re-enters.
  gateCursor?: GateCursorSlot;
}

// The errors that must leave a step untouched and unwind to their own
// handler: a Temporal cancel or continue-as-new, an operator redo, a spent session cap.
export function unwinds(error: unknown): boolean {
  return (
    wf.isCancellation(error) ||
    error instanceof wf.ContinueAsNew ||
    error instanceof GateBudgetExhausted ||
    error instanceof DesignCorrectionRefusedError ||
    error instanceof RedoRequested ||
    error instanceof SessionCapped
  );
}

// A panel run's seat (review-panels 4.2): the step and cycle it runs under,
// stated outright, and what the executor is told about the panel. Absent on a
// single agent's call, which reads the gate's step and cycle off the state as
// it always has.
interface PanelSeat {
  stepId: string;
  cycle: number;
  panel: PanelExecution;
}

// What a producer's revise turn carries from the round that failed: the accumulated comments, and
// the round's failed list (obligation-list-review-and-scoped-revision 2.2). Each rides the call only
// when it holds something.
type Carried = Pick<StepCallSpec, 'priorComments' | 'failedList'>;

function carriedFields(
  carried: Carried | undefined,
): Pick<ExecuteActivityFnInput, 'priorComments' | 'failedList'> {
  const priorComments = carried?.priorComments;
  return {
    ...(priorComments !== undefined && priorComments.length > 0 && { priorComments }),
    ...failedListField(carried?.failedList),
  };
}

async function callOne(
  state: GateCycleContext,
  executeActivityFn: ExecuteFn,
  activityType: string,
  carried: Carried | undefined,
  human: HumanStepResolver,
  independence?: IndependenceDemand,
  parameters?: Record<string, unknown>,
  seat?: PanelSeat,
): Promise<RawExecuteResult> {
  const callInput: ExecuteActivityFnInput = {
    correlationId: state.correlationId,
    activityType,
    changeRequestId: state.changeRequestId,
    ...(independence !== undefined && { independence }),
    ...(parameters !== undefined && { parameters }),
    ...(state.findingAnswers !== undefined && {
      parameters: { ...parameters, findingAnswers: state.findingAnswers },
    }),
    ...(seat === undefined
      ? {
          ...(state.currentStepId !== undefined && { stepId: state.currentStepId }),
          ...(state.currentCycle !== undefined && { cycle: state.currentCycle }),
        }
      : { stepId: seat.stepId, cycle: seat.cycle, panel: seat.panel }),
    ...(state.currentPhaseId !== null && { phaseId: state.currentPhaseId }),
    ...carriedFields(carried),
  };
  try {
    // A human validator/producer comes back `waiting`; each awaits its own
    // slot, so a gate with several humans converges without a loop.
    return await settle(await executeActivityFn(callInput), human, ({ answerTo }) =>
      executeActivityFn({ ...callInput, answerTo }),
    );
  } catch (error) {
    if (unwinds(error)) throw error;
    const failed = failedCall(error, callInput);
    return {
      status: 'failed',
      activityRecordId: failed.activityRecordId,
      outputData: null,
      errorMessage: failed.errorMessage,
      ...failureField(failed),
      ...interruptedField(failed.interrupted),
      ...(failed.baseCheckFailure !== undefined && { baseCheckFailure: failed.baseCheckFailure }),
    };
  }
}

// ── activity panels (_plans/review-panels.md, Phase 4) ─────────────────────
//
// One step, several agents, one consolidator. A step whose activity type is in
// a frozen panel-capable set asks that set's marker; on a history that has it,
// the step's assignment is resolved (`resolvePanels`, review-panels 4.1) and,
// when a panel is in force, the members run in parallel and the consolidator
// merges what they delivered into the step's one output. Everything after the
// call — the verdict, the producer's comments, the park — reads the
// consolidator's result as it would a single agent's.

// The panel-capable activity types, FROZEN per workflow-version marker
// (review-panels 4.2, Decisions R6). A copy, never the live
// `PANEL_CAPABLE_ACTIVITIES`: a type joining a marker's set after the marker
// shipped would replay a history recorded under it down the panel path. A
// panel-capable activity adds its OWN marker and set here, and its own replay
// fixture. The one marker the review types had, `activity-panel`, went with the
// workflow version bump (a review runs one reviewer, obligation-list-review-and-scoped-
// revision 5.2). `design-panel` (_plans/mvp-rework/09-design-panel.md): the two designs, a
// doer's panel — and, under the same marker, the members a parked step keeps
// (`panelCarry`).
export const DESIGN_PANEL_PATCH = 'design-panel';
export const TEST_DETERMINATION_PANEL_PATCH = 'test-determination-panel';
export const PANEL_CAPABLE_BY_MARKER: Readonly<Record<string, ReadonlySet<string>>> = {
  [DESIGN_PANEL_PATCH]: new Set(['solution_architect', 'detailed_design']),
  [TEST_DETERMINATION_PANEL_PATCH]: new Set(['test_determination']),
};

// A panel's members run inside a cancellation scope of their own (review-panels
// 4.9), so the panel can stop them without touching anything else in flight.
// `wf.CancellationScope` in a workflow; a dependency because it throws
// anywhere else, and the gate's tests drive `runGateCycle` directly.
export interface PanelScope {
  // Runs `fn` inside the scope: every activity it starts is the scope's.
  run<T>(fn: () => Promise<T>): Promise<T>;
  // Cancels every activity the scope started. Idempotent.
  cancel(): void;
}

// What a step needs to run a panel. Every field is optional, and `{}` — the
// default everywhere — is "no panel": nothing resolves, every type runs its
// one agent. The workflow hands `workflowPanelDeps(...)`.
export interface PanelDeps {
  checkpoint?: () => Promise<void>;
  // The `resolvePanels` activity. Absent: no type resolves to a panel.
  resolve?: (input: ResolvePanelsFnInput) => Promise<ResolvePanelsFnResult>;
  // How a member's run is executed: `executeActivityFn` proxied so that a
  // cancel waits for the run to stop (`WAIT_CANCELLATION_COMPLETED`). Absent:
  // the step's own execute function.
  executeMember?: ExecuteFn;
  // A fresh scope for one panel's members. Absent: no scope — a cancel stops
  // nothing, and the panel still waits for every member to settle.
  scope?: () => PanelScope;
  // Resolves once `fn` holds — `wf.condition`. With `redoPending`, it is how
  // a redo requested while the members run reaches them.
  condition?: (fn: () => boolean) => Promise<void>;
  // Whether an operator redo is pending for the run in flight
  // (`pause-cancel.ts` `redoPending`). Absent: never.
  redoPending?: () => boolean;
  // TEST SEAM: the frozen sets read in place of `PANEL_CAPABLE_BY_MARKER`, so a
  // spec can make a test-only type panel-capable without touching either the
  // production set or the live constant. Never set by the workflow.
  frozenSets?: Readonly<Record<string, ReadonlySet<string>>>;
}

// The panel deps the CR workflow and the phases step hand their steps. Only
// ever called inside a workflow: `wf.CancellationScope` and `wf.condition`
// throw anywhere else.
export function workflowPanelDeps(
  deps: Required<Pick<PanelDeps, 'resolve' | 'executeMember' | 'redoPending'>> &
    Pick<PanelDeps, 'checkpoint'>,
): PanelDeps {
  return {
    ...deps,
    scope: () => {
      const scope = new wf.CancellationScope();
      return {
        run: (fn) => scope.run(fn),
        cancel: () => {
          scope.cancel();
        },
      };
    },
    condition: async (fn) => {
      await deps.checkpoint?.();
      await wf.condition(fn);
    },
  };
}

// The marker whose frozen set holds this type, or null.
function panelMarkerOf(
  activityType: string,
  sets: Readonly<Record<string, ReadonlySet<string>>>,
): string | null {
  for (const [marker, types] of Object.entries(sets)) {
    if (types.has(activityType)) return marker;
  }
  return null;
}

// The types, of those given, a panel may run on this history: in a frozen set
// whose marker this history has. A type outside every set never asks a
// marker, so its steps record none and every history of them replays as it
// was recorded.
function panelTypes(
  activityTypes: readonly string[],
  patched: PatchCheck,
  panels: PanelDeps,
): string[] {
  const sets = panels.frozenSets ?? PANEL_CAPABLE_BY_MARKER;
  return [
    ...new Set(
      activityTypes.filter((type) => {
        const marker = panelMarkerOf(type, sets);
        return marker !== null && patched(marker);
      }),
    ),
  ];
}

// How each type resolved, by type. A type it does not name runs single.
type Resolutions = ReadonlyMap<string, PanelResolution>;

const NO_RESOLUTIONS: Resolutions = new Map();

// One `resolvePanels` for the given types at the given level — none at all for
// an empty list, which is what `panelTypes` answers on a history without the
// marker or for a type outside every frozen set.
async function resolvePanelsFor(
  state: ActivityContextLike,
  activityTypes: readonly string[],
  level: AssuranceLevel,
  panels: PanelDeps,
): Promise<Resolutions> {
  if (activityTypes.length === 0 || panels.resolve === undefined) return NO_RESOLUTIONS;
  const answer = await panels.resolve({
    correlationId: state.correlationId,
    changeRequestId: state.changeRequestId,
    activityTypes: [...activityTypes],
    level,
  });
  return new Map(Object.entries(answer));
}

// One agent call of a step, as the step states it.
interface StepCallSpec {
  activityType: string;
  priorComments?: string[] | undefined;
  failedList?: readonly FailedEntry[] | undefined;
  independence?: IndependenceDemand | undefined;
  parameters?: Record<string, unknown> | undefined;
}

// Where a panel runs, stated outright — never read off the gate state, which
// the last gate left set — the level its panel was bound at, and the round of
// calls it runs in.
interface PanelSite {
  stepId: string;
  cycle: number;
  level: AssuranceLevel;
  round: PanelRound;
}

// What one call of a step returned: the result the caller reads — the single
// agent's, or the panel's consolidator's (or why the panel stopped) — and,
// on a channel of their own, the records the panel's members wrote. The
// members' records never join the step's `activityRecordIds`, so they never
// reach `ParkedGate.activityRecordIds` (an override writes into the
// consolidator's folder only), `overriddenGateResult` or a seed's carry
// (review-panels 4.5). The consolidator's record names them
// (`inputData.panel.memberRecordIds`).
interface StepCall {
  result: RawExecuteResult;
  // The records a panel's members delivered (`PanelMembersRun`). Empty for a
  // single agent's call, and for a member that delivered nothing.
  members: PanelMembersRun;
  // The members whose result was a success — carried or run now — in panel order: what a plain
  // step keeps across its park (09). `members` also names the one that stopped the panel.
  kept: CarriedMember[];
}

const NO_MEMBERS: PanelMembersRun = { memberRecordIds: [], panelKeys: [] };

/**
 * The one helper a step's agent call goes through — a gate validator
 * (`runValidators`), a plain step (`runActivity`) and a producer's revise
 * turn (`runProducerRetry`) — given the resolution its caller bound:
 *
 *   - none, or `single` — the step's one agent, exactly as before panels;
 *   - `refused` — no activity runs; a blocked result naming the reason, which
 *     parks the step;
 *   - `panel` — `runPanel`.
 */
async function callStep(
  state: GateCycleContext,
  executeActivityFn: ExecuteFn,
  human: HumanStepResolver,
  call: StepCallSpec,
  site: PanelSite,
  resolution: PanelResolution | undefined,
  panels: PanelDeps,
  carry?: readonly CarriedMember[],
): Promise<StepCall> {
  if (resolution === undefined || resolution.kind === 'single') {
    const result = await callOne(
      state,
      executeActivityFn,
      call.activityType,
      call,
      human,
      call.independence,
      call.parameters,
    );
    return { result, members: NO_MEMBERS, kept: [] };
  }
  if (resolution.kind === 'refused') {
    return {
      result: panelRefused(call.activityType, resolution.reason),
      members: NO_MEMBERS,
      kept: [],
    };
  }
  return await runPanel(
    state,
    executeActivityFn,
    human,
    call,
    site,
    resolution.panel,
    panels,
    carry,
  );
}

// A panel that cannot run: nothing ran, and the step parks on the reason.
function panelRefused(activityType: string, reason: string): RawExecuteResult {
  return {
    status: 'blocked',
    parkOutcome: { kind: 'failure', reason: 'infrastructure' },
    activityRecordId: null,
    outputData: null,
    errorMessage: `${activityType} cannot run as a panel: ${reason}`,
  };
}

/**
 * A panel's run (review-panels 4.2, 4.5): every member in parallel, then the
 * consolidator from the panel as it was bound — its row, its agent, the
 * level — never a second resolution. Returns the consolidator's result, the
 * one the caller reads, and the members' records on their own channel.
 *
 * The consolidator runs on unanimous approval too: approvals differ in their
 * conditions, suggestions and answers, and only the consolidator merges them.
 * A member with no verdict, or a blocked one, stops the panel instead: no
 * consolidator, and the step reads why (`memberStop`). A redo requested
 * while the members run stops them; one pending once they are done stops the
 * panel before its consolidator starts. So does a round that unwound around
 * the panel (`PanelRound`): the panel rethrows what the round unwound with.
 */
async function runPanel(
  state: GateCycleContext,
  executeActivityFn: ExecuteFn,
  human: HumanStepResolver,
  call: StepCallSpec,
  site: PanelSite,
  panel: Panel,
  panels: PanelDeps,
  carry?: readonly CarriedMember[],
): Promise<StepCall> {
  const members = await runMembers(
    state,
    human,
    call,
    site,
    panel,
    { ...panels, executeMember: panels.executeMember ?? executeActivityFn },
    state.durablePanel?.read(call.activityType, site.cycle) ?? carry,
  );
  state.durablePanel?.write(call.activityType, site.cycle, members.kept);
  // Checked before the consolidator starts, and before a stopped panel parks
  // the step: an unwound round and a redo supersede both, and a park would
  // only announce a block the unwind then ends. The round's own error, never
  // a new one: the gate unwinds with what its sibling threw, whichever call's
  // rejection reaches the `Promise.all` first.
  if (site.round.unwound !== null) throw site.round.unwound.error;
  if (panels.redoPending?.() === true) throw new RedoRequested();
  if (members.stop !== null) {
    return { result: members.stop, members: members.delivered, kept: members.kept };
  }
  const result = await callOne(
    state,
    executeActivityFn,
    call.activityType,
    call,
    human,
    call.independence,
    call.parameters,
    {
      stepId: site.stepId,
      cycle: site.cycle,
      panel: {
        role: 'consolidator',
        agentId: panel.consolidatorAgentId,
        assignmentId: panel.assignmentId,
        level: site.level,
        ...copyOf(members.delivered),
      },
    },
  );
  return { result, members: members.delivered, kept: members.kept };
}

function copyOf(members: PanelMembersRun): PanelMembersRun {
  return { memberRecordIds: [...members.memberRecordIds], panelKeys: [...members.panelKeys] };
}

// What a panel's members did: the records they delivered, in the panel's
// order, and — when one of them had no verdict or was blocked — why the panel
// stopped. Null `stop`: every member delivered, and the consolidator runs.
interface MemberRound {
  delivered: PanelMembersRun;
  stop: RawExecuteResult | null;
  // The members that delivered a success, carried or run now (`StepCall.kept`).
  kept: CarriedMember[];
}

// The carried record for this seat, when the panel bound now has the same agent at its key.
function carriedFor(
  carry: readonly CarriedMember[] | undefined,
  member: { key: string; agentId: string },
): CarriedMember | undefined {
  return carry?.find((kept) => kept.key === member.key && kept.agentId === member.agentId);
}

/**
 * The members, in parallel, inside a cancellation scope the panel owns
 * (review-panels 4.9). The first member with no verdict, or a blocked one,
 * cancels the others; so does a redo requested while they run. Either way
 * every member is SETTLED before this returns — `executeMember` waits for a
 * cancelled run to stop — so nothing of the panel is still running when the
 * step parks or the workflow rewinds, and a delivery that lands after the
 * stop is never used.
 *
 * Members run headless only (review-panels Decisions, R2): no member waits on
 * a person or a hosted session, so no session cap can arise from one. One can
 * arise beside the panel — a sibling validator's person, in the same round —
 * and reaches the members through the round (`PanelRound`): the panel is open
 * in its round until its members settle, and a round that unwinds meanwhile
 * stops them and waits for them as the panel's own stop does.
 *
 * Telling the panel's own cancel from a workflow cancel: `callOne` rethrows
 * every cancellation (`unwinds`). A member cancelled AFTER the panel cancelled
 * its scope is the panel's own and is dropped; any other rejection — the
 * workflow's cancel reaching the scope through its parent — is rethrown once
 * every member has settled.
 */
async function runMembers(
  state: GateCycleContext,
  human: HumanStepResolver,
  call: StepCallSpec,
  site: PanelSite,
  panel: Panel,
  panels: PanelDeps & { executeMember: ExecuteFn },
  carry?: readonly CarriedMember[],
): Promise<MemberRound> {
  const scope = panels.scope?.() ?? UNSCOPED;
  // A member its step's last attempt delivered is not run again (09): its record stands.
  const toRun = panel.members.filter((member) => carriedFor(carry, member) === undefined);
  // What each member delivered before any stop, by key.
  const delivered = new Map<string, RawExecuteResult>();
  // Written from the members' continuations, read after they settle.
  const run: { stop: RawExecuteResult | null; stopped: boolean; settled: boolean } = {
    stop: null,
    stopped: false,
    settled: false,
  };
  const stopAll = (): void => {
    if (run.stopped) return;
    run.stopped = true;
    scope.cancel();
  };
  const runs = scope.run(() =>
    Promise.allSettled(
      toRun.map(async (member) => {
        const result = await callOne(
          state,
          panels.executeMember,
          call.activityType,
          call,
          human,
          call.independence,
          call.parameters,
          {
            stepId: site.stepId,
            cycle: site.cycle,
            panel: { role: 'member', key: member.key, agentId: member.agentId },
          },
        );
        // A delivery after the stop is not used.
        if (run.stopped) return;
        delivered.set(member.key, result);
        if (result.status !== 'success') {
          run.stop = memberStop(call.activityType, member.key, result);
          stopAll();
        }
      }),
    ),
  );
  const done = runs.then((outcomes) => {
    run.settled = true;
    return outcomes;
  });
  const open: OpenPanel = {
    stop: () => {
      if (!run.settled) stopAll();
    },
    settled: done,
  };
  site.round.open.add(open);
  let outcomes: Awaited<typeof done>;
  try {
    await watchForRedo(panels, () => run.settled, stopAll, done);
    outcomes = await done;
  } finally {
    site.round.open.delete(open);
  }
  for (const [i, outcome] of outcomes.entries()) {
    if (outcome.status === 'rejected' && !(run.stopped && wf.isCancellation(outcome.reason))) {
      // Rethrown as it is — it unwinds (a cap, a cancel), and its class is what the step reads —
      // so the member it came from is logged here (failure-logging-and-diagnosis 2.2).
      const member = toRun.at(i);
      workflowLog('warn', 'panel.member.rethrown', {
        ...describeTemporalFailure(outcome.reason),
        stepActivityType: call.activityType,
        stepId: site.stepId,
        cycle: site.cycle,
        memberKey: member?.key ?? null,
        agentId: member?.agentId ?? null,
        correlationId: state.correlationId,
        changeRequestId: state.changeRequestId,
      });
      throw outcome.reason;
    }
  }
  const withRecord = panel.members.flatMap((member) => {
    const id =
      carriedFor(carry, member)?.recordId ?? delivered.get(member.key)?.activityRecordId ?? null;
    return id === null ? [] : [{ key: member.key, id }];
  });
  const kept = panel.members.flatMap((member): CarriedMember[] => {
    const carried = carriedFor(carry, member);
    if (carried !== undefined) return [carried];
    const result = delivered.get(member.key);
    return result?.status === 'success' && result.activityRecordId !== null
      ? [{ key: member.key, agentId: member.agentId, recordId: result.activityRecordId }]
      : [];
  });
  return {
    delivered: {
      memberRecordIds: withRecord.map((m) => m.id),
      panelKeys: withRecord.map((m) => m.key),
    },
    stop: run.stop,
    kept,
  };
}

// Waits until the members settle or a redo is requested, and on a redo stops
// them (the caller then waits for them to settle and rethrows the redo).
// Without a condition to wait on (no workflow) there is nothing to watch.
async function watchForRedo(
  panels: PanelDeps,
  settled: () => boolean,
  stopAll: () => void,
  done: Promise<unknown>,
): Promise<void> {
  const { condition, redoPending } = panels;
  if (condition === undefined || redoPending === undefined) return;
  try {
    await condition(() => settled() || redoPending());
  } catch (error) {
    // The wait itself was cancelled — the workflow's cancel. The members are
    // being cancelled with it; settle them before the cancel unwinds.
    stopAll();
    await done;
    throw error;
  }
  if (!settled()) stopAll();
}

// ── a round of calls (review-panels 4.9) ───────────────────────────────────
//
// The calls that run together share a round: a gate round's validators, all
// in one `Promise.all`. One that throws what `unwinds` recognises — a
// sibling's session cap or redo out of its person's wait, a cancel — rejects
// the `Promise.all`, and the gate parks or rewinds at once. A panel in the same
// round would not know: its scope watches only `redoPending`, its members ran
// on, and once they settled its consolidator started, during the park or after
// the rewind — `redoPending` is false on a cap, and `applyRedo` clears it on a
// redo. So the round unwinds first: every panel whose members are still
// running is cancelled and SETTLED, the round is marked unwound, and only then
// is the error rethrown; a panel reads the mark before its consolidator
// (`runPanel`). A plain step and a revise turn are rounds of one call, with
// nothing beside it to unwind.
//
// A round with no panel open unwinds exactly as it always did: nothing is
// cancelled, nothing is awaited, and the error is rethrown in the same turn.
interface PanelRound {
  // The panels of this round whose members are still running.
  open: Set<OpenPanel>;
  // Set by the first call that threw an unwinding error: what it threw, and
  // the settlement of every panel open at that moment (null: none was).
  unwound: { error: unknown; settled: Promise<unknown> | null } | null;
}

interface OpenPanel {
  // Stops the panel's members, as the panel's own stop does. Idempotent.
  stop(): void;
  // Resolves once every member has settled; never rejects.
  settled: Promise<unknown>;
}

function newRound(): PanelRound {
  return { open: new Set(), unwound: null };
}

// What a call of `round` that threw `error` must wait for before rethrowing
// it, or null when nothing: an error that does not unwind, or a round with no
// panel open when it first unwound. The first unwinding error stops every
// open panel; every later one waits for the same settlement.
function unwindRound(round: PanelRound, error: unknown): Promise<unknown> | null {
  if (!unwinds(error)) return null;
  if (round.unwound === null) {
    const open = [...round.open];
    for (const panel of open) panel.stop();
    round.unwound = {
      error,
      settled: open.length === 0 ? null : Promise.allSettled(open.map((panel) => panel.settled)),
    };
  }
  return round.unwound.settled;
}

// No scope: a cancel stops nothing (outside a workflow, with no scope given).
const UNSCOPED: PanelScope = {
  run: (fn) => fn(),
  cancel: () => {
    // nothing to cancel
  },
};

// Why a panel stopped on one of its members (review-panels 4.5), as the step
// reads it: a member with no verdict is the step's no-verdict — a gate parks
// on it as on a lone no-verdict, a plain step fails as a failed single run
// does — and a blocked member blocks the step as a blocked single run does.
// Either way it names the member, and no record stands for the step.
function memberStop(activityType: string, key: string, result: RawExecuteResult): RawExecuteResult {
  const reason = result.errorMessage ?? 'no reason recorded';
  const blocked = result.status === 'blocked';
  return {
    status: blocked ? 'blocked' : 'failed',
    activityRecordId: null,
    outputData: null,
    errorMessage: blocked
      ? `${activityType} panel member ${key} blocked: ${reason}`
      : `${activityType} panel member ${key} produced no verdict: ${reason}`,
    panelMember: key,
    ...failureField(result),
    // A member's interruption is the panel's: the gate parks it as interrupted.
    ...interruptedField(result.interrupted),
    ...failedRecordsField(result),
  };
}

// The level a plain step's panel resolves at (review-panels 4.4): the one a
// gate on the same state would run at with no level source of its own — the
// max over what is hoisted (a phase's inherited CR level first, then the
// step results), pinned when an operator pinned it, raised to L3 by a one-way
// door — and the floor (`DEFAULT_ASSURANCE_LEVEL`) when nothing hoisted one.
// At CR level that is the triage's level once the triage has run; in a phase,
// the CR's level as the phase inherited it.
function plainStepAssurance(state: ActivityContextLike): AssuranceLevel {
  const resolved = resolveAssurance([
    state.inheritedAssurance ?? null,
    ...[...(state.stepResults?.values() ?? [])].map((result) => result.outputData),
  ]);
  if (resolved.pinned) return resolved.level;
  return oneWayDoorSeen(state, []) ? raiseAssurance(resolved.level, 3) : resolved.level;
}

// The lines the producer's revise turn is handed: one per rejection, never a
// blank one. A rejection that carried no text says so — prod CR-1's release
// planner was handed `[cycle 1][plan_review_l2] ` twice and revised against
// nothing.
function accumulateRejectComments(
  decisions: RawExecuteResult[],
  verdicts: GateVerdict[],
  validators: readonly string[],
  cycle: number,
): string[] {
  const out: string[] = [];
  for (const [i, d] of decisions.entries()) {
    if (verdicts.at(i) !== 'rejected') continue;
    const commentsField = readReviewerVerdict(d.outputData).comments;
    const comments =
      commentsField !== null && commentsField.trim() !== ''
        ? commentsField
        : 'rejected without comments';
    const validator = validators.at(i) ?? '';
    out.push(`[cycle ${String(cycle)}][${validator}] ${comments}`);
  }
  return out;
}

// The round's rejections as the failed list reads them, in the gate's order: the validator that
// answered, its record, its output and whether a person gave it.
function rejectedVerdicts(
  decisions: readonly RawExecuteResult[],
  verdicts: readonly GateVerdict[],
  validators: readonly string[],
): RoundVerdict[] {
  return decisions.flatMap((d, i): RoundVerdict[] =>
    verdicts.at(i) === 'rejected'
      ? [
          {
            validator: validators.at(i) ?? '',
            recordId: d.activityRecordId,
            outputData: d.outputData,
            byPerson: d.byPerson === true,
          },
        ]
      : [],
  );
}

// A must-fix is the REVIEWER'S VERDICT saying "not like this" (Phase 10): a
// structured review whose `verdict` is `revise`, or a prose reviewer who
// rejected. Comment kinds are advisory metadata and never decide this — a
// `revise` with only "suggestion" comments is still a revise. `onExhausted:
// 'pass'` exists so an advisory review never parks the pipeline on a human;
// it was never meant to wave a rejection through, and once did: a minimal
// design got its cycles, the reviewer returned `revise`, the count was spent,
// and the gate reported success straight into planning.
//
// Called only for a rejected decision, so a prose rejection is a must-fix by
// definition; the structured branch reads the verdict the contract recorded.
function hasMustFix(decision: RawExecuteResult): boolean {
  const payload = structuredReviewPayload(decision.outputData);
  if (payload === null) return true;
  return payload['verdict'] === 'revise';
}

// The contract's verdict object, under either key a review record uses:
// `payload` (contract finalized) or `structuredVerdict` (a human reviewer's
// route), read through the reader (`verdictPayloadsOf`: the stored payload,
// then the verdict copy — the hosted signal's too). A prose review has neither.
function structuredReviewPayload(
  outputData: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const payloads = verdictPayloadsOf(outputData);
  return asRecord(payloads.stored) ?? asRecord(payloads.copy);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

// A no-verdict never approves: it fails `all`, and it stays in the
// denominator of `majority`, so it cannot help a minority win by shrinking it.
function isApproved(verdicts: GateVerdict[], policy: 'all' | 'majority'): boolean {
  if (policy === 'all') return verdicts.every((v) => v === 'approved');
  const approvals = verdicts.filter((v) => v === 'approved').length;
  return approvals > verdicts.length / 2;
}

type CycleResult =
  | { kind: 'approved' }
  | {
      kind: 'blocked';
      outputData?: Record<string, unknown> | null;
      errorMessage?: string;
      failure?: StepFailure;
      parkOutcome?: StepExecutionResult['parkOutcome'];
      interrupted?: StepInterruption;
      // A validator a person stepped into (04): the gate parks it stepped in; the round's other
      // verdicts are thrown away — the carried-on gate re-runs from cycle 1.
      steppedIn?: StepSteppedIn;
      budgetContinuationStop?: StepExecutionResult['budgetContinuationStop'];
      failedRecordIds?: string[];
      baseCheckFailure?: NonNullable<StepExecutionResult['baseCheckFailure']>;
    }
  // A validator's run was interrupted (01-session-resume, Decision 7): the gate parks it before
  // any verdict is read — an interrupted reviewer is no `no_verdict` and no rejection — and keeps
  // the decisions already in, so the re-entry runs only the seats without one.
  | {
      kind: 'interrupted';
      interrupted: StepInterruption;
      errorMessage: string;
      failure?: StepFailure;
      parkOutcome?: StepExecutionResult['parkOutcome'];
      decided: ReadonlyMap<string, RawExecuteResult>;
      failedRecordIds?: string[];
    }
  // `mustFix` rides out of the cycle because only the gate knows whether this
  // was the LAST one — and that is where a pass-on-exhaustion gets vetoed.
  // `noVerdict` too: beside a real rejection a no-verdict lets the producer
  // revise, but on the last cycle it parks the gate (`finishExhaustedGate`).
  // `failedList`: what this round failed on (obligation-list-review-and-scoped-revision 2.1), for
  // the producer's revise turn.
  // `progress`: the round counted against the revise before it (verified-review-cycle 8.1); null
  // when no revise delivered since the round before, or not every validator judged.
  | {
      kind: 'continue';
      mustFix: boolean;
      noVerdict: string | null;
      failedList: FailedEntry[];
      progress: RoundProgress | null;
    };

// What one round of validators did. `validators` is the list that RAN, in the
// gate's order, and `decisions` lines up with it — every reader downstream
// (the verdicts, the no-verdict reason, G3, the producer's comments, the
// must-fix veto) indexes the two by position. `skipped` is the gate's
// reviewers left out because verification did not pass; empty in a history
// recorded before `verify-before-review`.
interface ValidatorRound {
  validators: readonly string[];
  decisions: RawExecuteResult[];
  skipped: readonly string[];
  blocked: RawExecuteResult | undefined;
}

async function runValidators(
  state: GateCycleContext,
  cfg: GateCycleStepConfig,
  effective: EffectiveGateConfig,
  executeActivityFn: ExecuteFn,
  recordIds: string[],
  human: HumanStepResolver,
  patched: PatchCheck,
  round: {
    stepId: string;
    cycle: number;
    panels: PanelDeps;
    // The round's decisions already in when an interrupted round is re-entered (`gate-cursor.ts`):
    // a validator named here is not run again, and its record is already in `recordIds`.
    decided: ReadonlyMap<string, RawExecuteResult>;
    refresh?: GateMemory['verificationRefresh'];
  },
): Promise<ValidatorRound> {
  // Which author each reviewer sits apart from. How far is the change request's
  // frozen policy (`review-and-ship.independence.*`), read by the executor at the
  // level the gate states in `parameters` — never decided here.
  //
  // Review-only gates explicitly skip author retries. Their nominal producer
  // is inert even with several review rounds, so a matching reviewer has no
  // author to be independent of. Old one-cycle definitions retain that same
  // exemption. Other validators always keep their independence demand. Only a
  // frozen definition still has one: the final review before it sent fixes to
  // the developer (`cr_reviewer` producing itself, `retryProducer: false`).
  // Today's step 9 is produced by `developer`, so `cr_reviewer` sits apart from it.
  const producerInert = cfg.retryProducer === false;
  const demandFor = (validatorType: string): IndependenceDemand | undefined =>
    producerInert && validatorType === cfg.producerActivityType
      ? undefined
      : { producerActivityType: cfg.producerActivityType };
  // Told, never sniffed: a review contract must not infer its own level from
  // its activity type. The gate resolved it, so the gate states it, and it
  // reaches the contract's gate context as `stepParameters.assuranceLevel`.
  const parameters = { assuranceLevel: effective.assurance };
  // Who runs each validator this round (review-panels 4.3): ONE resolution
  // for the round's panel-capable reviewers, at the gate's EFFECTIVE level —
  // which can rise above the triage's — bound for the round. A verifier never
  // runs as a panel. A round with no panel-capable reviewer, or on a history
  // without the marker, resolves nothing and runs exactly as before.
  const { panels } = round;
  const eligible = panelTypes(
    effective.validators.filter((vt) => validatorRoleOf(cfg, vt) === 'reviewer'),
    patched,
    panels,
  );
  const resolutions =
    eligible.length === 0
      ? NO_RESOLUTIONS
      : await resolvePanelsFor(state, eligible, effective.assurance, panels);
  // A panel that cannot run parks the gate on its reason before anyone runs:
  // the round could not be judged, and nothing it ran would be used.
  if (
    cfg.doerFlow?.name === 'doer-review-and-do' &&
    eligible.some((vt) => resolutions.get(vt)?.kind === 'panel')
  ) {
    return {
      validators: [],
      decisions: [],
      skipped: [],
      blocked: panelRefused(cfg.producerActivityType, 'The selected flow requires one reviewer'),
    };
  }
  const refused = eligible.flatMap((vt) => {
    const resolution = resolutions.get(vt);
    return resolution?.kind === 'refused' ? [panelRefused(vt, resolution.reason)] : [];
  });
  const [firstRefused] = refused;
  if (firstRefused !== undefined) {
    return {
      validators: [],
      decisions: [],
      skipped: [],
      blocked: {
        ...firstRefused,
        errorMessage: refused.map((r) => r.errorMessage).join('; '),
      },
    };
  }
  // The round's validators are one round of calls (`PanelRound`): the first
  // that throws an unwinding error stops every panel still running beside it,
  // and the error leaves only once they have settled. With no panel open the
  // rethrow is immediate, as it always was — no await is added on any path.
  const site: PanelSite = {
    stepId: round.stepId,
    cycle: round.cycle,
    level: effective.assurance,
    round: newRound(),
  };
  const call = async (vt: string): Promise<RawExecuteResult> => {
    const kept = round.decided.get(vt);
    if (kept !== undefined) return kept;
    try {
      const role = validatorRoleOf(cfg, vt);
      admitLocalCheck(state, role, round.cycle);
      const intent: GateDispatchIntent = {
        kind: role === 'reviewer' ? 'reviewer' : 'check',
        gateStepKey:
          state.currentPhaseId === null
            ? `cr/${round.stepId}`
            : `phase:${state.currentPhaseId}/${round.stepId}`,
        physicalCycle: round.cycle,
      };
      const execute: ExecuteFn = (input) => executeActivityFn(input, intent);
      const member = panels.executeMember;
      const memberPanels =
        member === undefined
          ? panels
          : {
              ...panels,
              executeMember: ((input) => member(input, intent)) as ExecuteFn,
            };
      const made = await callStep(
        state,
        execute,
        human,
        {
          activityType: vt,
          independence: demandFor(vt),
          parameters:
            role === 'local_check' && round.refresh !== undefined
              ? { ...parameters, forceFreshVerification: true, verificationRefresh: round.refresh }
              : parameters,
        },
        site,
        resolutions.get(vt),
        memberPanels,
      );
      await retainValidatorDecision(state, cfg, vt, round.cycle, made.result);
      return made.result;
    } catch (error) {
      const settling = unwindRound(site.round, error);
      if (settling !== null) await settling;
      throw error;
    }
  };
  const ran = await verifyThenReview(cfg, effective.validators, call, patched);
  if (round.refresh !== undefined) {
    for (const vt of ran.skipped) {
      const saved = round.decided.get(vt);
      if (saved !== undefined && inferVerdict(saved) === 'rejected') {
        ran.validators = [...ran.validators, vt];
        ran.decisions.push(saved);
      }
    }
  }
  const kept = new Set(round.decided.values());
  for (const d of ran.decisions) {
    if (d.activityRecordId !== null && !kept.has(d)) recordIds.push(d.activityRecordId);
  }
  return {
    ...ran,
    blocked: ran.decisions.find((d) => d.status === 'blocked'),
  };
}

function admitLocalCheck(
  state: GateCycleContext,
  role: import('@rogo/api-schemas').CrGateValidatorRole,
  cycle: number,
): void {
  if (role !== 'local_check') return;
  const budget = state.durableGate?.budget();
  if (
    budget != null &&
    budget.checkFailures >= budget.checkAllowance &&
    budget.checkFailedCycle !== cycle
  )
    throw new GateBudgetExhausted('checks');
}

async function retainValidatorDecision(
  state: GateCycleContext,
  cfg: GateCycleStepConfig,
  validator: string,
  cycle: number,
  result: RawExecuteResult,
): Promise<void> {
  const owner = state.durableGate;
  if (owner === undefined) return;
  const cursor = await owner.read();
  if (cursor === null) return;
  const decided = new Map(cursor.decided);
  if (result.status === 'success') decided.set(validator, result);
  const recordId = result.activityRecordId;
  if (recordId !== null && !cursor.memory.recordIds.includes(recordId))
    cursor.memory.recordIds.push(recordId);
  const rejected =
    validatorRoleOf(cfg, validator) === 'local_check' &&
    result.status === 'success' &&
    result.interrupted === undefined &&
    result.outputData?.['environmentFailure'] !== true &&
    inferVerdict(result) === 'rejected';
  await owner.write({ ...cursor, decided }, 'open', rejected ? cycle : undefined);
}

// The order a round runs in (_plans/pipeline-efficiency.md #10). Under
// `verify-before-review` the gate's verifiers — the deterministic checks,
// `classifyValidator` — run first, and its reviewers run only when every
// verifier approved. A phase that fails its own checks goes back to the
// developer without a 15-minute review of code that does not pass, and a
// reviewer that does run starts from a passed verification (the gate history
// tells it so) instead of re-running the suite to find out. A verifier with
// no verdict is not a pass either: the reviewers stay out and the gate parks
// on it, as a lone no-verdict always has.
//
// Only a gate that holds BOTH kinds asks the patch check, so every other gate
// — and every history of one — records no marker and replays untouched. A
// history recorded before the marker keeps the one `Promise.all`.
async function verifyThenReview(
  cfg: GateCycleStepConfig,
  validators: readonly string[],
  call: (validatorType: string) => Promise<RawExecuteResult>,
  patched: PatchCheck,
): Promise<Omit<ValidatorRound, 'blocked'>> {
  const verifiers = validators.filter((vt) => validatorRoleOf(cfg, vt) !== 'reviewer');
  const reviewers = validators.filter((vt) => validatorRoleOf(cfg, vt) === 'reviewer');
  if (verifiers.length === 0 || reviewers.length === 0 || !patched(VERIFY_FIRST_PATCH)) {
    return {
      validators,
      decisions: await Promise.all(validators.map((vt) => call(vt))),
      skipped: [],
    };
  }
  const verified = await Promise.all(verifiers.map((vt) => call(vt)));
  const passed = verified.every((d) => inferVerdict(d) === 'approved');
  const reviewed = passed ? await Promise.all(reviewers.map((vt) => call(vt))) : [];
  // Back into the gate's order, so a round that ran everything lines up
  // exactly as a parallel one did. Positional, like the lists it merges.
  const pending = { verifier: [...verified], other: [...reviewed] };
  const ran: string[] = [];
  const decisions: RawExecuteResult[] = [];
  for (const vt of validators) {
    const decision =
      validatorRoleOf(cfg, vt) === 'reviewer' ? pending.other.shift() : pending.verifier.shift();
    if (decision === undefined) continue;
    ran.push(vt);
    decisions.push(decision);
  }
  return { validators: ran, decisions, skipped: passed ? [] : reviewers };
}

// G3 — false-success guard: a reviewer approving while the deterministic
// verifier rejects in the same cycle is a first-class signal, independent of
// the gate's own pass/fail. Pure + deterministic, so replay-safe; it only
// publishes (a command) on the rare disagreement path.
//
// Under `verify-before-review` it cannot fire: a reviewer runs only after
// every verifier approved, so no reviewer ever sits beside a failed
// verification — what G3 watched for is now prevented by the order itself.
// It stays for the histories recorded before the marker, which ran both in
// one `Promise.all` and can still disagree on replay.
async function flagFalseSuccess(
  state: GateCycleContext,
  cfg: GateCycleStepConfig,
  cycle: number,
  round: { decisions: RawExecuteResult[]; verdicts: GateVerdict[]; validators: readonly string[] },
  publishEventFn: PublishFn,
): Promise<void> {
  const outcomes: ValidatorOutcome[] = round.decisions.map((d, i) => ({
    activityType: round.validators.at(i) ?? '',
    role:
      validatorRoleOf(cfg, round.validators.at(i) ?? '') === 'reviewer' ? 'reviewer' : 'verifier',
    verdict: round.verdicts.at(i) ?? 'rejected',
    evidenceCount: evidenceCountOf(d.outputData),
  }));
  const falseSuccess = assessFalseSuccess(outcomes);
  if (!falseSuccess.suspected) return;
  await publishEventFn({
    type: 'cr.review.suspected_false_success',
    correlationId: state.correlationId,
    changeRequestId: state.changeRequestId,
    ...(state.currentPhaseId !== null && { phaseId: state.currentPhaseId }),
    data: {
      cycle,
      producer: cfg.producerActivityType,
      approvingReviewers: falseSuccess.approvingReviewers,
      rejectingVerifiers: falseSuccess.rejectingVerifiers,
      minReviewerEvidence: falseSuccess.minReviewerEvidence,
    },
  });
}

function verificationChange(
  run: GateRun,
  round: ValidatorRound,
): { refresh: VerificationRefresh; rejected: FailedEntry[] } | null {
  const { step, memory, patched } = run;
  const { validators, decisions } = round;
  const cfg = step.config;
  const check = decisions.find(
    (_, i) => validatorRoleOf(cfg, validators.at(i) ?? '') === 'local_check',
  );
  if (
    check === undefined ||
    (check.outputData?.['verificationDrift'] === undefined &&
      !decisions.some((d) => inferVerdict(d) === 'rejected'))
  )
    return null;
  const rejected = failedListOfRound(
    rejectedVerdicts(
      decisions,
      decisions.map((d) => inferVerdict(d)),
      validators,
    ),
  ).filter((entry) => !supersededVerification(entry, memory.verificationRefresh));
  const refresh = verificationRefreshOf(check, rejected, memory.producerDeliveryRecordId);
  if (refresh === null || !patched(VERIFICATION_REFRESH_PATCH)) return null;
  if (
    decisions.some(
      (d) =>
        (d !== check && d.status !== 'success') ||
        d.byPerson === true ||
        d.interrupted !== undefined ||
        d.baseCheckFailure !== undefined,
    )
  )
    return null;
  return { refresh, rejected };
}

async function refreshVerification(
  run: GateRun,
  effective: EffectiveGateConfig,
  cycle: number,
  round: ValidatorRound,
  { refresh, rejected }: { refresh: VerificationRefresh; rejected: FailedEntry[] },
): Promise<CycleResult> {
  const { state, step, memory } = run;
  const { validators, decisions } = round;
  const cfg = step.config;
  const prior = memory.verificationRefresh;
  if (prior !== undefined) {
    return {
      kind: 'blocked',
      parkOutcome: { kind: 'failure', reason: 'environment' },
      errorMessage: `Verification inputs changed twice: ${prior.drift.fields.join(', ')}; then ${refresh.drift.fields.join(', ')}`,
      outputData: { verificationDrift: refresh.drift, previousVerificationDrift: prior.drift },
      failedRecordIds: decisions.flatMap((d) =>
        d.activityRecordId === null ? [] : [d.activityRecordId],
      ),
    };
  }
  const owner = state.durableGate;
  const live = await owner?.read();
  if (owner === undefined || live?.at !== 'validators' || live.cycle !== cycle)
    return round.blocked === undefined
      ? {
          kind: 'blocked',
          parkOutcome: { kind: 'failure', reason: 'environment' },
          errorMessage: 'Cannot refresh verification without the current gate checkpoint',
          failedRecordIds: [refresh.checkRecordId],
        }
      : blockedCycle(round.blocked);
  const forget = validators.filter((type) => {
    const role = validatorRoleOf(cfg, type);
    if (role !== 'reviewer') return role === 'local_check';
    const entries = rejected.filter((entry) => entry.source !== 'plan' && entry.reviewer === type);
    const previous = live.decided.get(type);
    if (previous !== undefined && inferVerdict(previous) === 'approved')
      return usesVerificationReceipt(previous.outputData);
    return entries.length > 0 && entries.every((entry) => supersededVerification(entry, refresh));
  });
  const kept = new Map([...live.decided].filter(([name]) => !forget.includes(name)));
  memory.verificationRefresh = refresh;
  await owner.write({ ...live, memory, decided: kept }, 'open', undefined, forget);
  return runSingleCycle(run, effective, cycle, kept);
}

async function reviewRound(
  run: GateRun,
  effective: EffectiveGateConfig,
  cycle: number,
  decided: ReadonlyMap<string, RawExecuteResult>,
): Promise<ValidatorRound> {
  const { state, step, executeActivityFn, human, patched, panels, memory } = run;
  const { recordIds } = memory;
  const cfg = step.config;
  state.cyclesUsedByStep?.set(step.stepIndex, cycle);
  state.currentCycle = cycle;

  // WHO reviews is the level's answer, not the step's (review-levels Phase 3),
  // and the cycle is judged on the validators that RAN — a reviewer left out
  // behind a failed verification said nothing, and is neither an approval nor
  // a no-verdict.
  const reviewers = effective.validators.filter((vt) => validatorRoleOf(cfg, vt) === 'reviewer');
  const seat = doerFlowOf(cfg.doerFlow).reviewer({
    turn: cycle,
    producer: cfg.producerActivityType,
    reviewers,
    author: memory.deliveryAuthor,
  });
  const round = await runValidators(
    state,
    cfg,
    effective,
    seat === null
      ? executeActivityFn
      : (input, intent) =>
          executeActivityFn(
            input.activityType === seat.reviewer
              ? {
                  ...input,
                  flowTurn: {
                    ...seat,
                    role: 'review',
                    ...(cfg.doerFlow?.evidence === true && { evidence: true }),
                  },
                }
              : input,
            intent,
          ),
    recordIds,
    human,
    patched,
    { stepId: step.id, cycle, panels, decided, refresh: memory.verificationRefresh },
  );

  if (!seat || round.blocked) return round;
  const at = round.validators.indexOf(seat.reviewer);
  if (at === -1 && round.skipped.includes(seat.reviewer)) return round;
  const result = round.decisions.at(at === -1 ? round.decisions.length : at);
  if (!result || !explicitFlowVerdict(result))
    return {
      ...round,
      blocked: {
        status: 'blocked',
        activityRecordId: null,
        outputData: null,
        errorMessage: 'An explicit independent verdict on the candidate is required',
      },
    };
  if (result.status === 'success' && result.activityRecordId && isReviewRevision(result.outputData))
    memory.correction = { ...seat, role: 'publish', revisionId: result.activityRecordId };
  return round;
}

async function runSingleCycle(
  run: GateRun,
  effective: EffectiveGateConfig,
  cycle: number,
  decided: ReadonlyMap<string, RawExecuteResult>,
): Promise<CycleResult> {
  const { state, step, memory, patched, publishEventFn } = run;
  const { accumulated } = memory;
  const cfg = step.config;
  const round = await reviewRound(run, effective, cycle, decided);
  const { validators, decisions, skipped, blocked } = round;
  const change = verificationChange(run, round);
  if (change !== null) return refreshVerification(run, effective, cycle, round, change);
  if (blocked) return blockedCycle(blocked);
  // A target-base check prevented this call from reviewing or revising anything.
  // A sibling's real rejection cannot turn that prerequisite failure into an author retry.
  const baseCheck = decisions.find((decision) => decision.baseCheckFailure !== undefined);
  if (baseCheck !== undefined) return blockedCycle(baseCheck);
  const environment = decisions.find(
    (decision) => decision.outputData?.['environmentFailure'] === true,
  );
  if (environment !== undefined) return blockedCycle({ ...environment, status: 'blocked' });

  // Before any verdict is read: an interrupted run said nothing. Only a round
  // that HAS an interruption asks the marker, so every history without one
  // records none and replays untouched; one recorded before it (the check
  // answers false) reads the round as it did then — a no-verdict.
  const interruptedAt = decisions.findIndex((d) => d.interrupted !== undefined);
  const interrupted = decisions.at(interruptedAt)?.interrupted;
  if (interrupted !== undefined && patched(INTERRUPTED_GATE_PATCH)) {
    return {
      kind: 'interrupted',
      interrupted,
      errorMessage: `${validators.at(interruptedAt) ?? ''}: ${
        decisions.at(interruptedAt)?.errorMessage ?? interruptionMessage(interrupted.cause)
      }`,
      ...failureField(decisions.at(interruptedAt) ?? {}),
      decided: decidedOf(validators, decisions),
      failedRecordIds: decisions.flatMap(
        (decision) => failedRecordsField(decision).failedRecordIds ?? [],
      ),
    };
  }

  if (memory.correction)
    return { kind: 'continue', failedList: [], progress: null, noVerdict: null, mustFix: true };
  const verdicts = cycleVerdicts(decisions, patched);
  workflowLog('debug', 'gate.round.verdicts', {
    changeRequestId: state.changeRequestId,
    phaseId: state.currentPhaseId,
    stepId: step.id,
    cycle,
    validators,
    verdicts,
    skipped,
  });
  const rejectedCheck = validators.some(
    (validator, index) =>
      validatorRoleOf(cfg, validator) !== 'reviewer' && verdicts.at(index) === 'rejected',
  );

  await flagFalseSuccess(state, cfg, cycle, { decisions, verdicts, validators }, publishEventFn);

  // A round whose reviewers were left out is never an approval, whatever the
  // policy: under `majority` the verifiers alone could otherwise outvote a
  // review that never happened.
  if (!rejectedCheck && skipped.length === 0 && isApproved(verdicts, cfg.approvalPolicy)) {
    return approvalWithDecisions(memory, validators, decisions);
  }

  // A no-verdict with no real rejection beside it parks the gate: no cycle is
  // spent and the producer does not run, because there is nothing to revise
  // against. Resume re-runs the gate from cycle 1 — the retry every other
  // failed step gets (review-gate-robustness Phase 1).
  const noVerdict = noVerdictReason(decisions, verdicts, validators);
  if (noVerdict !== null && !verdicts.includes('rejected')) {
    // The first no-verdict's kind: the reason names every one, `failure` the first that has one.
    const failed = decisions.find(
      (d, i) =>
        verdicts.at(i) === 'no_verdict' && (d.failure !== undefined || d.parkOutcome !== undefined),
    );
    return {
      kind: 'blocked',
      errorMessage: noVerdict,
      ...failureField(failed ?? {}),
      parkOutcome: failed?.parkOutcome ?? { kind: 'failure', reason: 'no_verdict' },
      failedRecordIds: decisions.flatMap(
        (decision) => failedRecordsField(decision).failedRecordIds ?? [],
      ),
    };
  }

  // A failed verification reaches the producer the way any rejection does: its
  // failing commands and their output, under its own name.
  accumulated.push(...accumulateRejectComments(decisions, verdicts, validators, cycle));
  // Beside the accumulated comments, the round's failed list: every rejection of THIS round as
  // entries — a reviewer's disputes as it stamped them, a failed verification, a person's
  // comments. Read from the outputs already in hand; pure, so replay sees the same list.
  const { failedList: incoming, completionReasons } = failedListForHistory(
    rejectedVerdicts(decisions, verdicts, validators),
    patched,
    memory.verificationRefresh,
  );
  const failedList = withOutstandingFindings(memory, incoming, validators, decisions);
  if (
    validators.some(
      (type, index) =>
        validatorRoleOf(cfg, type) === 'other_check' && verdicts.at(index) === 'rejected',
    )
  )
    return rejectedOtherCheck(run, validators, decisions, verdicts, failedList);
  await publishEventFn({
    type: 'cr.gate.cycle.iterated',
    correlationId: state.correlationId,
    changeRequestId: state.changeRequestId,
    ...(state.currentPhaseId !== null && { phaseId: state.currentPhaseId }),
    data: iteratedData(cycle, accumulated, verdicts, round, failedList),
  });
  return finishRejectedRound(
    run,
    cycle,
    {
      decisions,
      verdicts,
      validators,
      skipped,
      noVerdict,
      failedList,
    },
    completionReasons,
  );
}

async function rejectedOtherCheck(
  run: GateRun,
  validators: readonly string[],
  decisions: readonly RawExecuteResult[],
  verdicts: readonly GateVerdict[],
  failedList: FailedEntry[],
): Promise<CycleResult> {
  const { memory, state } = run;
  const cfg = run.step.config;
  memory.failedList = failedList;
  const cursor = await state.durableGate?.read();
  if (cursor !== undefined && cursor !== null) {
    const decided = new Map(
      [...cursor.decided].filter(
        ([type, decision]) =>
          validatorRoleOf(cfg, type) !== 'other_check' || inferVerdict(decision) !== 'rejected',
      ),
    );
    await state.durableGate?.write(
      { ...cursor, decided, memory: memory.findingProtocol === 2 ? memory : cursor.memory },
      'open',
      undefined,
      validators.filter(
        (type, index) =>
          validatorRoleOf(cfg, type) === 'other_check' && verdicts.at(index) === 'rejected',
      ),
    );
  }
  return {
    kind: 'blocked',
    errorMessage: 'gate check rejected; resume retries the check against this delivery',
    parkOutcome: { kind: 'review_verdict', reason: 'check_rejected' },
    failedRecordIds: decisions.flatMap(
      (decision) =>
        failedRecordsField(decision).failedRecordIds ??
        (decision.activityRecordId === null ? [] : [decision.activityRecordId]),
    ),
  };
}

function approvalWithDecisions(
  memory: GateMemory,
  validators: readonly string[],
  decisions: readonly RawExecuteResult[],
): CycleResult {
  const unresolved = withOutstandingFindings(memory, [], validators, decisions);
  if (unresolved.length === 0) {
    if (memory.findingProtocol === 2) memory.failedList = [];
    return { kind: 'approved' };
  }
  return {
    kind: 'blocked',
    errorMessage: 'The reviewer must decide every outstanding finding before approval.',
    parkOutcome: { kind: 'failure', reason: 'no_verdict' },
    failedRecordIds: [],
  };
}

function withOutstandingFindings(
  memory: GateMemory,
  incoming: FailedEntry[],
  validators: readonly string[],
  decisions: readonly RawExecuteResult[],
): FailedEntry[] {
  if (memory.findingProtocol !== 2) return incoming;
  const answers = decisions.flatMap((decision, index) => {
    if (decision.status !== 'success') return [];
    const payload = verdictPayloadsOf(decision.outputData);
    return [
      { reviewer: validators.at(index) ?? '', rows: closedRowsIn(payload.stored ?? payload.copy) },
    ];
  });
  const outstanding = outstandingFindings(memory.failedList, incoming, answers);
  if (memory.producerDeliveryRecordId && answers.some((answer) => answer.rows.length > 0)) {
    memory.pendingFindings = contestedFindings(
      outstanding,
      responsesIn(memory.reviseOutputs.at(-1)),
      answers,
      memory.producerDeliveryRecordId,
    );
  }
  return [
    ...outstanding,
    ...incoming.filter((entry) => entry.source !== 'reviewer' || entry.origin === undefined),
  ];
}

function failedListForHistory(
  rejected: readonly RoundVerdict[],
  patched: PatchCheck,
  refresh: GateMemory['verificationRefresh'],
): { failedList: FailedEntry[]; completionReasons: boolean } {
  const preparedFailures = failedListOfRound(rejected).filter(
    (entry) => !supersededVerification(entry, refresh),
  );
  const completionReasons =
    preparedFailures.some(
      (entry) => entry.source === 'verifier' && entry.completion !== undefined,
    ) && patched(COMPLETION_REASON_ROUTING_PATCH);
  const failedList = completionReasons
    ? preparedFailures
    : preparedFailures.filter(
        (entry) => entry.source !== 'verifier' || entry.completion === undefined,
      );
  return { failedList, completionReasons };
}

async function finishRejectedRound(
  run: GateRun,
  cycle: number,
  round: Parameters<typeof roundProgressFor>[2],
  completionReasons: boolean,
): Promise<CycleResult> {
  const { memory, state } = run;
  const { decisions, verdicts, validators, skipped, noVerdict } = round;
  const failedList = [...round.failedList];
  const completionHandoff = completionGateHandoffOf(failedList);
  const routeCompletion = completionHandoff !== null && completionReasons;
  if (routeCompletion && !completionHandoff.mayUseDesignCorrection)
    return completionBlockedCycle(memory, failedList, decisions, completionHandoff);
  // A verifier's rejection carries no structured verdict, so it is a must-fix
  // (`hasMustFix`): a phase that fails its own checks never passes on
  // exhaustion.
  await state.rejectedDesignRound?.(cycle, rejectedVerdicts(decisions, verdicts, validators));
  // The existing callback above alone may route an automatic upstream correction. A typed
  // remedy cannot fabricate that review/ledger evidence or send unsupported work to this doer.
  if (routeCompletion)
    return completionBlockedCycle(memory, failedList, decisions, completionHandoff);
  const mustFix =
    failedList.some((entry) => entry.source === 'reviewer' && entry.origin !== undefined) ||
    decisions.some((d, i) => verdicts.at(i) === 'rejected' && hasMustFix(d));
  const progress = roundProgressFor(memory, cycle, {
    decisions,
    verdicts,
    validators,
    skipped,
    noVerdict,
    failedList,
  });
  return { kind: 'continue', mustFix, noVerdict, failedList, progress };
}

function completionBlockedCycle(
  memory: GateMemory,
  failedList: FailedEntry[],
  decisions: readonly RawExecuteResult[],
  handoff: CompletionGateHandoff,
): CycleResult {
  memory.failedList = failedList;
  return {
    kind: 'blocked',
    outputData: { completionPark: handoff },
    errorMessage: handoff.reason,
    parkOutcome: handoff.parkOutcome,
    failedRecordIds: decisions.flatMap((decision) =>
      decision.activityRecordId === null ? [] : [decision.activityRecordId],
    ),
  };
}

// The round counted against the revise that answered the round before (verified-review-cycle 8.1):
// only when one delivered for THIS round (`revisedAgainst.cycle`) — a first rejection, a gate that
// does not revise and a re-run of the same delivery are not fix attempts — and every validator
// judged: a reviewer left out behind a failed check, or one that gave no verdict, said nothing
// about what was fixed. A person who sent the work back is already in the loop: nothing to ask.
// Pure: read from the outputs in hand and the gate's memory.
function roundProgressFor(
  memory: GateMemory,
  cycle: number,
  round: {
    decisions: readonly RawExecuteResult[];
    verdicts: readonly GateVerdict[];
    validators: readonly string[];
    skipped: readonly string[];
    noVerdict: string | null;
    failedList: readonly FailedEntry[];
  },
): RoundProgress | null {
  const revised = memory.revisedAgainst;
  if (revised?.cycle !== cycle) return null;
  if (round.skipped.length > 0 || round.noVerdict !== null) return null;
  if (round.decisions.some((d, i) => round.verdicts.at(i) === 'rejected' && d.byPerson === true))
    return null;
  return roundProgressOf({
    round: cycle,
    handed: revised.handed,
    fixes: revised.fixes,
    raised: round.failedList,
    verdicts: round.decisions.map((decision, i) => ({
      validator: round.validators.at(i) ?? '',
      outputData: decision.outputData,
    })),
  });
}

// A round that stopped on a blocked validator: the gate parks on its reason.
function blockedCycle(blocked: RawExecuteResult): CycleResult {
  return {
    kind: 'blocked',
    outputData: blocked.outputData,
    ...(blocked.errorMessage !== null && { errorMessage: blocked.errorMessage }),
    ...failureField(blocked),
    ...interruptedField(blocked.interrupted),
    ...steppedInField(blocked.steppedIn),
    ...continuationStopField(blocked),
    ...failedRecordsField(blocked),
  };
}

// The round's decisions that stand — every validator that delivered one, by type. An interrupted
// run, a failed one and a blocked one are not decisions: their seats run again on re-entry.
function decidedOf(
  validators: readonly string[],
  decisions: readonly RawExecuteResult[],
): ReadonlyMap<string, RawExecuteResult> {
  const decided = new Map<string, RawExecuteResult>();
  for (const [i, d] of decisions.entries()) {
    const validator = validators.at(i);
    if (validator !== undefined && d.status === 'success' && d.interrupted === undefined) {
      decided.set(validator, d);
    }
  }
  return decided;
}

// The `cr.gate.cycle.iterated` payload. A round that left its reviewers out
// also names the validators that ran — `decisions` has one entry per validator
// that RAN, and must never be read against the gate's full list — and the
// ones it skipped behind a failed check (`skipped`). A round recorded while
// the design gate still had concern lenses may also name `lensesSkipped`; no
// round writes it now.
function iteratedData(
  cycle: number,
  accumulated: string[],
  verdicts: GateVerdict[],
  round: Pick<ValidatorRound, 'validators' | 'skipped'>,
  failedList: readonly FailedEntry[],
): Record<string, unknown> {
  const data = {
    cycle,
    accumulated,
    decisions: verdicts,
    ...(failedList.length > 0 && { failedList }),
  };
  if (round.skipped.length === 0) return data;
  return { ...data, validators: round.validators, skipped: round.skipped };
}

async function runProducerRetry(
  state: GateCycleContext,
  cfg: GateCycleStepConfig,
  carried: { accumulated: string[]; failedList: readonly FailedEntry[] },
  recordIds: string[],
  executeActivityFn: ExecuteFn,
  human: HumanStepResolver,
  turn: ReviseTurn,
): Promise<
  | { ok: true; outputData: Record<string, unknown> | null; deliveryRecordId: string | null }
  | {
      ok: false;
      status: 'failed' | 'blocked';
      errorMessage?: string;
      failure?: StepFailure;
      parkOutcome?: StepExecutionResult['parkOutcome'];
      interrupted?: StepInterruption;
      steppedIn?: StepSteppedIn;
      budgetContinuationStop?: StepExecutionResult['budgetContinuationStop'];
      failedRecordIds?: string[];
      baseCheckFailure?: NonNullable<StepExecutionResult['baseCheckFailure']>;
    }
> {
  const revised = await reviseTurn(
    state,
    executeActivityFn,
    human,
    cfg.producerActivityType,
    carried,
    turn,
  );
  if (revised.activityRecordId !== null) recordIds.push(revised.activityRecordId);
  if (revised.status === 'success')
    return { ok: true, outputData: revised.outputData, deliveryRecordId: revised.activityRecordId };
  return {
    ok: false,
    status: revised.status === 'blocked' ? 'blocked' : 'failed',
    ...(revised.errorMessage !== null && { errorMessage: revised.errorMessage }),
    ...failureField(revised),
    ...interruptedField(revised.interrupted),
    ...steppedInField(revised.steppedIn),
    ...continuationStopField(revised),
    ...failedRecordsField(revised),
  };
}

// What a revise turn needs beyond the producer's call: where it runs and at
// which level (the gate's effective one, the NEXT cycle), the patch check and
// panel deps, and the gate's memory of the producer's panel (`producerPanel`).
interface ReviseTurn {
  site: PanelSite;
  patched: PatchCheck;
  panels: PanelDeps;
  // The members the producer's most recent panel run in THIS gate delivered —
  // the ones its consolidator merged last — or none. Kept by the gate for its
  // whole run; a revise turn that runs the members replaces it.
  producerPanel: { last: PanelMembersRun };
  plain?: boolean;
}

/**
 * A producer's revise turn through `callStep` (review-panels 4.4), at the
 * gate's effective level and under the NEXT cycle, as a single producer's
 * always has. A panel producer revises the way its contract says
 * (`Panel.reviseBy`):
 *
 *   - `panel` — every member revises against the reviewers' comments, and
 *     the consolidator merges again, with the same comments;
 *   - `consolidator` — the consolidator alone: ONE call, as the consolidator
 *     of the panel this turn bound (its agent, row and level — never a second
 *     resolution at the told level), handed the members of the producer's
 *     most recent panel run in this gate to merge again with the comments. A
 *     gate whose producer has not run its members here hands none.
 *
 * No review type revises as a producer in the default tables (the final
 * review's fixes are `developer`'s, at CR scope: no phase, the gate step key
 * `cr/<step id>`), so on today's tables only a type outside every frozen set
 * reaches here, and it asks no marker.
 */
async function reviseTurn(
  state: GateCycleContext,
  executeActivityFn: ExecuteFn,
  human: HumanStepResolver,
  producerActivityType: string,
  carried: { accumulated: string[]; failedList: readonly FailedEntry[] },
  turn: ReviseTurn,
): Promise<RawExecuteResult> {
  const told: Carried = { priorComments: carried.accumulated, failedList: carried.failedList };
  const { site, patched, panels, producerPanel } = turn;
  if (turn.plain === true) {
    const published = await callStep(
      state,
      executeActivityFn,
      human,
      { activityType: producerActivityType, ...told },
      site,
      undefined,
      panels,
    );
    return published.result;
  }
  const eligible = panelTypes([producerActivityType], patched, panels);
  const resolutions =
    eligible.length === 0
      ? NO_RESOLUTIONS
      : await resolvePanelsFor(state, eligible, site.level, panels);
  const resolution = resolutions.get(producerActivityType);
  if (resolution?.kind === 'panel' && resolution.panel.reviseBy === 'consolidator') {
    const { panel } = resolution;
    return await callOne(
      state,
      executeActivityFn,
      producerActivityType,
      told,
      human,
      undefined,
      undefined,
      {
        stepId: site.stepId,
        cycle: site.cycle,
        panel: {
          role: 'consolidator',
          agentId: panel.consolidatorAgentId,
          assignmentId: panel.assignmentId,
          level: site.level,
          ...copyOf(producerPanel.last),
        },
      },
    );
  }
  const made = await callStep(
    state,
    executeActivityFn,
    human,
    { activityType: producerActivityType, ...told },
    site,
    resolution,
    panels,
  );
  if (made.members.memberRecordIds.length > 0) producerPanel.last = made.members;
  return made.result;
}

// The marker for an interrupted gate's re-entry at its cycle (01-session-resume,
// Decision 7, "Gates"). Asked only when a round or a revise turn of the gate was
// interrupted, so a history with no interruption records none and replays
// untouched; one recorded before it parks the round as it did then and Resume
// re-runs the gate from cycle 1.
const INTERRUPTED_GATE_PATCH = 'interrupted-gate-reentry';

// One gate's run: what every round of it is handed, and its memory across rounds.
interface GateRun {
  state: GateCycleContext;
  step: Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;
  executeActivityFn: ExecuteFn;
  publishEventFn: PublishFn;
  human: HumanStepResolver;
  patched: PatchCheck;
  panels: PanelDeps;
  memory: GateMemory;
  // The last rejected round's progress (8.1), for the stage that decides on its revise (8.2).
  progress: RoundProgress | null;
}

function freshGateMemory(): GateMemory {
  return {
    accumulated: [],
    recordIds: [],
    failedList: [],
    // Outputs of the producer's in-gate revise turns. They are not in
    // `stepResults` (the gate owns them), and a revise is exactly where the
    // first one-way decision tends to appear — so the effective config is
    // re-resolved from them at the top of every cycle. Monotonic: an escalation
    // never de-escalates, which is what keeps replay deterministic.
    reviseOutputs: [],
    escalationPublished: false,
    // Whether the round that spent the last cycle raised a must-fix. It is the
    // veto on `onExhausted: 'pass'` — see `hasMustFix`.
    mustFixOutstanding: false,
    // The no-verdicts of that same round, if any: they park the gate instead
    // of letting it exhaust or pass.
    noVerdictOutstanding: null,
    // The members the producer's latest panel run in this gate delivered, for a
    // consolidator-alone revise turn to merge again (`reviseTurn`).
    producerPanel: { last: NO_MEMBERS },
  };
}

// An interrupted gate parks: its cursor goes into the run's slot for the re-entry, and the result
// says it was interrupted (the park's `cause`).
function interruptedGate(
  run: GateRun,
  at: Pick<GateCursor, 'at' | 'cycle' | 'decided'>,
  ended: {
    status: 'failed' | 'blocked';
    errorMessage: string;
    failure?: StepFailure;
    interrupted: StepInterruption;
    failedRecordIds?: string[];
  },
): StepExecutionResult {
  const { state, step, memory } = run;
  if (state.gateCursor !== undefined) {
    state.gateCursor.held = {
      phaseId: state.currentPhaseId,
      stepIndex: step.stepIndex,
      stepId: step.id,
      ...at,
      memory,
    };
  }
  return {
    status: ended.status,
    activityRecordIds: [...memory.recordIds],
    outputData: null,
    errorMessage: ended.errorMessage,
    ...failureField(ended),
    interrupted: ended.interrupted,
    parkOutcome: { kind: 'failure', reason: 'interrupted', code: ended.interrupted.cause },
    ...(ended.failedRecordIds !== undefined && { failedRecordIds: ended.failedRecordIds }),
  };
}

// `panels` is optional and trailing, like every parameter added after
// `patched`: `{}` resolves no panel, so a caller that hands none runs every
// step's one agent exactly as before.
//
// A gate parked on an interruption re-enters where it stopped (`gate-cursor.ts`): at the
// interrupted round's cycle with the decisions already in, or straight at the producer's revise
// turn that was interrupted.
export async function runGateCycle(
  state: GateCycleContext,
  step: Extract<WorkflowStepRow, { kind: 'gate_cycle' }>,
  executeActivityFn: ExecuteFn,
  publishEventFn: PublishFn,
  human: HumanStepResolver,
  patched: PatchCheck,
  panels: PanelDeps = {},
): Promise<StepExecutionResult> {
  const owner = state.durableGate;
  if (owner === undefined) throw new Error('gate requires its canonical durable accounting owner');
  state.currentStepId = step.id;
  const resumed = await owner.read();
  const memory = resumed?.memory ?? freshGateMemory();
  if (resumed === null && step.config.levelId !== undefined && state.findingProtocol?.() === true)
    memory.findingProtocol = 2;
  const run: GateRun = {
    state,
    step,
    executeActivityFn,
    publishEventFn,
    human,
    patched,
    panels,
    memory,
    progress: null,
  };
  state.findingAnswers = memory.findingAnswers;
  const parkedBudget = owner.budget();
  if (parkedBudget?.exhaustedBudget != null) {
    return finishExhaustedGate(
      state,
      step.config,
      resolveEffectiveGateConfig(step.config, state, memory.reviseOutputs),
      publishEventFn,
      {
        accumulated: memory.accumulated,
        recordIds: memory.recordIds,
        mustFixOutstanding: memory.mustFixOutstanding,
        noVerdict: memory.noVerdictOutstanding,
        budget: parkedBudget.exhaustedBudget,
        counters: parkedBudget,
      },
    );
  }
  let cursor: GateCursor = (await withoutChecksAfterPark(state, step.config, owner, resumed)) ?? {
    phaseId: state.currentPhaseId,
    stepIndex: step.stepIndex,
    stepId: step.id,
    at: 'validators',
    cycle: 1,
    decided: NO_DECISIONS,
    memory,
  };
  for (;;) {
    state.currentCycle = cursor.cycle;
    const effective = resolveEffectiveGateConfig(step.config, state, memory.reviseOutputs);
    await owner.configureBudget(
      effective.maxCycles,
      step.config.maxCheckFailures,
      memory.findingProtocol,
    );
    await owner.write(cursor);
    memory.escalationPublished = await announceEscalation(
      state,
      step.config,
      effective,
      memory.escalationPublished,
      publishEventFn,
    );
    const stage = await runGateStage(run, effective, cursor, owner);
    if (stage.result !== null) return stage.result;
    cursor = stage.cursor;
  }
}

type GateAccounting = NonNullable<ActivityContextLike['durableGate']>;

async function withoutChecksAfterPark(
  state: GateCycleContext,
  cfg: GateCycleStepConfig,
  owner: GateAccounting,
  resumed: GateCursor | null,
): Promise<GateCursor | null> {
  if (resumed?.at !== 'validators' || state.resumedPark === undefined) return resumed;
  const checks = [...resumed.decided.keys()].filter(
    (type) => validatorRoleOf(cfg, type) !== 'reviewer',
  );
  if (checks.length === 0 || !state.resumedPark.reasksChecks()) return resumed;
  const cursor: GateCursor = {
    ...resumed,
    decided: new Map([...resumed.decided].filter(([type]) => !checks.includes(type))),
  };
  await owner.write(cursor, 'open', undefined, checks);
  return cursor;
}

interface GateStage {
  cursor: GateCursor;
  result: StepExecutionResult | null;
}

async function runGateStage(
  run: GateRun,
  effective: EffectiveGateConfig,
  cursor: GateCursor,
  owner: GateAccounting,
): Promise<GateStage> {
  if (cursor.at === 'revise') {
    const finding = findingToDecide(run.memory);
    if (finding !== undefined)
      return {
        cursor,
        result: {
          status: 'blocked',
          activityRecordIds: run.memory.recordIds,
          outputData: null,
          finding,
          errorMessage: finding.reviewerReason,
        },
      };
    const result = await gateRevise(run, effective, cursor.cycle);
    await owner.write(cursor);
    return { cursor: { ...cursor, at: 'validators', decided: NO_DECISIONS }, result };
  }
  let ended: StepExecutionResult | null;
  try {
    ended = await gateRound(run, effective, cursor.cycle, cursor.decided);
  } catch (error) {
    if (!(error instanceof GateBudgetExhausted)) throw error;
    // The corrected delivery already exists; the grant returns directly to its validators.
    const live = await owner.read();
    await owner.write({ ...cursor, decided: live?.decided ?? cursor.decided });
    return { cursor, result: await exhaustGateBudget(run, effective, cursor, owner, error.budget) };
  }
  if (ended !== null) {
    const live = await owner.read();
    await owner.write(
      { ...cursor, decided: live?.decided ?? cursor.decided },
      ended.status === 'success' ? 'passed' : 'open',
    );
    return { cursor, result: ended };
  }
  const budget = owner.budget();
  if (budget === null) throw new Error('completed gate round lost its canonical accounting');
  const at = run.step.config.retryProducer === false ? 'validators' : 'revise';
  const next: GateCursor = { ...cursor, at, cycle: cursor.cycle + 1, decided: NO_DECISIONS };
  await owner.write(next);
  const exhausted = exhaustedGateBudget(budget);
  if (exhausted !== null) {
    return {
      cursor: next,
      result: await exhaustGateBudget(run, effective, next, owner, exhausted),
    };
  }
  // The cursor already names the revise: a Resume of the question sends it.
  return {
    cursor: next,
    result:
      at === 'revise' && run.memory.findingProtocol !== 2 ? await askIfNotConverging(run) : null,
  };
}

// The convergence rule (verified-review-cycle 8.2): after a real fix attempt with reviewer concerns
// still open, a round that fixed no more than it raised — or raised again a concern the revise
// claimed to fix — gets no further revise. The gate parks on one question to the person instead,
// the way a gate asks a person (an exhausted gate asks for rounds the same way): the findings, the
// two checkpoints' text and what the revise tried, as the park's reason. Resume sends the revise
// anyway (the cursor already names it), override accepts the work, redo starts again. A gate
// authored `onBlock: fail` has no one to ask and revises as before. Null: revise.
// Retired behind `GATE_RUNS_TO_MAX_PATCH`: a history that takes it logs the round
// (`gate.convergence.revised`) and revises — the gate runs to approval or its round budget; the
// question is asked only in histories recorded before that marker.
async function askIfNotConverging(run: GateRun): Promise<StepExecutionResult | null> {
  const { progress } = run;
  run.progress = null;
  const deps = run.state.convergence;
  if (progress === null || deps === undefined || run.step.config.onBlock === 'fail') return null;
  const decision = convergenceDecisionOf(progress);
  if (decision.kind !== 'ask') return null;
  if (deps.runsToMax?.() === true) {
    workflowLog('info', 'gate.convergence.revised', {
      changeRequestId: run.state.changeRequestId,
      phaseId: run.state.currentPhaseId,
      stepId: run.step.id,
      producer: run.step.config.producerActivityType,
      ...progressCounts(progress),
      because: decision.because,
    });
    return null;
  }
  if (!deps.patched()) return null;
  const revised = run.memory.revisedAgainst;
  const recordId = revised?.deliveryRecordId ?? null;
  const checkpoints =
    recordId === null
      ? { unavailable: 'the revise named no delivery record' }
      : await convergenceCheckpointsOf(deps, recordId);
  const fixes = revised?.fixes ?? null;
  workflowLog('info', 'gate.convergence.asked', {
    changeRequestId: run.state.changeRequestId,
    phaseId: run.state.currentPhaseId,
    stepId: run.step.id,
    producer: run.step.config.producerActivityType,
    ...progressCounts(progress),
    because: decision.because,
    ...('unavailable' in checkpoints && { checkpointsUnavailable: checkpoints.unavailable }),
  });
  return {
    status: 'blocked',
    activityRecordIds: run.memory.recordIds,
    parkOutcome: { kind: 'review_verdict', reason: 'not_converging' },
    outputData: {
      convergence: {
        round: progress.round,
        producer: run.step.config.producerActivityType,
        ...progressCounts(progress),
        because: decision.because,
        repeatedEntryIds: progress.repeated.map((concern) => concern.entryId),
        newEntryIds: progress.new.map((concern) => concern.entryId),
        checkpointRecordId: recordId,
      },
    },
    errorMessage: renderConvergenceQuestion({
      producer: run.step.config.producerActivityType,
      progress,
      decision,
      fixes,
      checkpoints,
    }),
  };
}

// The two checkpoints' text; why not, when the read failed (the question is asked either way).
async function convergenceCheckpointsOf(
  deps: GateConvergenceDeps,
  recordId: string,
): Promise<{ text: string } | { unavailable: string }> {
  try {
    return await deps.checkpoints(recordId);
  } catch (error) {
    if (unwinds(error)) throw error;
    return { unavailable: describeTemporalFailure(error).message };
  }
}

function progressCounts(progress: RoundProgress): {
  handed: number;
  fixed: number;
  new: number;
  open: number;
  repeated: number;
} {
  return {
    handed: progress.handed,
    fixed: progress.fixed.length,
    new: progress.new.length,
    open: progress.open.length,
    repeated: progress.repeated.length,
  };
}

function exhaustedGateBudget(budget: GateBudgetView): GateBudget | null {
  if (budget.checkFailures >= budget.checkAllowance) return 'checks';
  if (budget.reviewRounds >= budget.roundAllowance) return 'review';
  return null;
}

async function exhaustGateBudget(
  run: GateRun,
  effective: EffectiveGateConfig,
  cursor: GateCursor,
  owner: GateAccounting,
  budget: GateBudget,
): Promise<StepExecutionResult> {
  await owner.exhaust(budget, cursor.at);
  const result = await finishExhaustedGate(
    run.state,
    run.step.config,
    effective,
    run.publishEventFn,
    {
      accumulated: run.memory.accumulated,
      recordIds: run.memory.recordIds,
      mustFixOutstanding: run.memory.mustFixOutstanding,
      noVerdict: run.memory.noVerdictOutstanding,
      budget,
      counters: owner.budget(),
    },
  );
  if (result.status === 'success') await owner.write(cursor, 'passed');
  return result;
}

const NO_DECISIONS: ReadonlyMap<string, RawExecuteResult> = new Map();

// One round of the gate's validators. The gate's result when the round ends the gate (approved,
// blocked, interrupted), else null — the round's rejections are in the gate's memory.
async function gateRound(
  run: GateRun,
  effective: EffectiveGateConfig,
  cycle: number,
  decided: ReadonlyMap<string, RawExecuteResult>,
): Promise<StepExecutionResult | null> {
  const { memory } = run;
  const cycleResult = await runSingleCycle(run, effective, cycle, decided);
  logGateRound(run, cycle, cycleResult);
  if (cycleResult.kind === 'approved') {
    memory.mustFixOutstanding = false;
    memory.noVerdictOutstanding = null;
    return { status: 'success', activityRecordIds: memory.recordIds, outputData: null };
  }
  if (cycleResult.kind === 'interrupted') {
    return interruptedGate(
      run,
      { at: 'validators', cycle, decided: cycleResult.decided },
      { status: 'blocked', ...cycleResult },
    );
  }
  if (cycleResult.kind === 'blocked') {
    return {
      status: 'blocked',
      activityRecordIds: memory.recordIds,
      outputData: cycleResult.outputData ?? null,
      ...(cycleResult.errorMessage !== undefined && {
        errorMessage: cycleResult.errorMessage,
      }),
      ...failureField(cycleResult),
      ...interruptedField(cycleResult.interrupted),
      ...steppedInField(cycleResult.steppedIn),
      ...continuationStopField(cycleResult),
      ...(cycleResult.failedRecordIds !== undefined && {
        failedRecordIds: cycleResult.failedRecordIds,
      }),
      ...(cycleResult.baseCheckFailure !== undefined && {
        baseCheckFailure: cycleResult.baseCheckFailure,
      }),
    };
  }
  memory.mustFixOutstanding = cycleResult.mustFix;
  memory.noVerdictOutstanding = cycleResult.noVerdict;
  memory.failedList = cycleResult.failedList;
  run.progress = cycleResult.progress;
  return null;
}

// One info line per gate round (run-logging 4.1): the round's outcome and why, never the
// accumulated comments. The verdicts are on the round's own records and events.
function logGateRound(run: GateRun, cycle: number, result: CycleResult): void {
  const base = {
    changeRequestId: run.state.changeRequestId,
    phaseId: run.state.currentPhaseId,
    stepId: run.step.id,
    stepIndex: run.step.stepIndex,
    producer: run.step.config.producerActivityType,
    cycle,
    outcome: result.kind,
  };
  if (result.kind === 'approved') workflowLog('info', 'gate.round.decided', base);
  else if (result.kind === 'continue')
    workflowLog('info', 'gate.round.decided', {
      ...base,
      mustFix: result.mustFix,
      failedCount: result.failedList.length,
      // Fixed vs new against the revise before it (verified-review-cycle 8.1).
      ...(result.progress !== null && { progress: progressCounts(result.progress) }),
      ...(result.noVerdict !== null && { noVerdict: boundedText(result.noVerdict) }),
    });
  else
    workflowLog('info', 'gate.round.decided', {
      ...base,
      ...(result.errorMessage !== undefined && { reason: boundedText(result.errorMessage) }),
      ...(result.failure !== undefined && { failureType: result.failure.type }),
      ...(result.interrupted !== undefined && { interruptedCause: result.interrupted.cause }),
      ...(result.kind === 'blocked' && result.steppedIn !== undefined && { steppedIn: true }),
      ...(result.kind === 'blocked' &&
        result.baseCheckFailure !== undefined && { baseCheckFailure: result.baseCheckFailure }),
      ...(result.failedRecordIds !== undefined && {
        failedRecordIds: result.failedRecordIds.slice(-5),
      }),
    });
}

// The producer's revise turn after round `cycle`, filed under `cycle + 1`. The gate's result when
// the turn ends the gate (it failed, was blocked or was interrupted), else null.
async function gateRevise(
  run: GateRun,
  effective: EffectiveGateConfig,
  cycle: number,
): Promise<StepExecutionResult | null> {
  const { state, step, executeActivityFn, human, patched, panels, memory } = run;
  const cfg = step.config;
  // Before the producer revises, drop any human verdicts for this gate's
  // validators so the next cycle re-requests every reviewer against the
  // revised work (no stale approval carries over).
  human.clearVerdicts(cfg.validatorActivityTypes);
  // The cursor names the actual author revision and its following validators.
  state.currentCycle = cycle;
  const executeMember = panels.executeMember;
  const retry = await runProducerRetry(
    state,
    cfg,
    { accumulated: memory.accumulated, failedList: memory.failedList },
    memory.recordIds,
    (input) =>
      executeActivityFn(memory.correction ? { ...input, flowTurn: memory.correction } : input, {
        kind: 'producer',
        gateStepKey:
          state.currentPhaseId === null
            ? `cr/${step.id}`
            : `phase:${state.currentPhaseId}/${step.id}`,
        physicalCycle: cycle,
      }),
    human,
    {
      // A round of its own: the producer's one call.
      site: { stepId: step.id, cycle, level: effective.assurance, round: newRound() },
      patched,
      panels:
        executeMember === undefined
          ? panels
          : {
              ...panels,
              executeMember: (input) =>
                executeMember(input, {
                  kind: 'producer',
                  gateStepKey:
                    state.currentPhaseId === null
                      ? `cr/${step.id}`
                      : `phase:${state.currentPhaseId}/${step.id}`,
                  physicalCycle: cycle,
                }),
            },
      producerPanel: memory.producerPanel,
      ...(memory.correction !== undefined && { plain: true }),
    },
  );
  if (retry.ok) {
    if (
      retry.deliveryRecordId !== null &&
      retry.deliveryRecordId !== memory.verificationRefresh?.deliveryRecordId
    )
      delete memory.verificationRefresh;
    // Only the latest revision stays whole (`projectReviseOutputs`): every gate write saves memory.
    if (memory.correction !== undefined) memory.deliveryAuthor = memory.correction.assignment;
    else if (cfg.doerFlow !== undefined) memory.deliveryAuthor = cfg.producerActivityType;
    delete memory.correction;
    memory.reviseOutputs = projectReviseOutputs([...memory.reviseOutputs, retry.outputData]);
    memory.producerDeliveryRecordId = retry.deliveryRecordId;
    // What the round under `cycle` is counted against (verified-review-cycle 8.1): this revise's
    // handed list and the `fixes` rows it delivered.
    memory.revisedAgainst = {
      cycle,
      handed: [...memory.failedList],
      fixes: fixesOfDelivery(retry.outputData),
      deliveryRecordId: retry.deliveryRecordId,
    };
    return null;
  }
  // As for a round: only an interrupted turn asks the marker.
  if (retry.interrupted !== undefined && patched(INTERRUPTED_GATE_PATCH)) {
    return interruptedGate(
      run,
      { at: 'revise', cycle, decided: NO_DECISIONS },
      {
        status: retry.status,
        errorMessage: `${cfg.producerActivityType}: ${
          retry.errorMessage ?? interruptionMessage(retry.interrupted.cause)
        }`,
        ...failureField(retry),
        interrupted: retry.interrupted,
        ...(retry.failedRecordIds !== undefined && { failedRecordIds: retry.failedRecordIds }),
      },
    );
  }
  return {
    status: retry.status,
    activityRecordIds: memory.recordIds,
    outputData: null,
    ...(retry.errorMessage !== undefined && { errorMessage: retry.errorMessage }),
    ...failureField(retry),
    // A revise turn a person stepped into (04): the gate parks it stepped in.
    ...steppedInField(retry.steppedIn),
    ...continuationStopField(retry),
    ...(retry.failedRecordIds !== undefined && { failedRecordIds: retry.failedRecordIds }),
    ...(retry.baseCheckFailure !== undefined && { baseCheckFailure: retry.baseCheckFailure }),
  };
}

// The gate ran out of cycles without an approval. Whether that is a pass or a
// block is the whole decision here, and it is worth its own function because
// it is the one place the pipeline can move forward over an objection.
async function finishExhaustedGate(
  state: GateCycleContext,
  cfg: GateCycleStepConfig,
  effective: EffectiveGateConfig,
  publishEventFn: PublishFn,
  spent: {
    accumulated: string[];
    recordIds: string[];
    mustFixOutstanding: boolean;
    noVerdict: string | null;
    budget: GateBudget;
    counters: GateBudgetView | null;
  },
): Promise<StepExecutionResult> {
  // `pass` is for advisory reviews only. An outstanding must-fix blocks, no
  // matter what the step config says — the alternative is shipping work its
  // own reviewer said was not acceptable. So does a last round in which a
  // validator produced no verdict: nobody reviewed that part of the work.
  const passOnExhaustion =
    spent.budget === 'review' &&
    effective.onExhausted === 'pass' &&
    !spent.mustFixOutstanding &&
    spent.noVerdict === null;
  workflowLog('warn', 'gate.exhausted', {
    changeRequestId: state.changeRequestId,
    phaseId: state.currentPhaseId,
    stepId: state.currentStepId,
    producer: cfg.producerActivityType,
    budget: spent.budget,
    ...(spent.counters !== null && { counters: spent.counters }),
    mustFixOutstanding: spent.mustFixOutstanding,
    passThrough: passOnExhaustion,
    ...(spent.noVerdict !== null && { noVerdict: boundedText(spent.noVerdict) }),
  });
  await publishEventFn({
    type: 'cr.gate.max_cycles',
    correlationId: state.correlationId,
    changeRequestId: state.changeRequestId,
    ...(state.currentPhaseId !== null && { phaseId: state.currentPhaseId }),
    data: {
      producer: cfg.producerActivityType,
      validators: effective.validators,
      accumulated: spent.accumulated,
      // A pass-through is still an exhausted gate, and saying so is what makes
      // it auditable rather than invisible.
      passed: passOnExhaustion,
      exhaustedBudget: spent.budget,
      ...(spent.counters === null ? {} : { budget: spent.counters }),
      mustFixOutstanding: spent.mustFixOutstanding,
      ...(spent.noVerdict !== null && { noVerdict: spent.noVerdict }),
    },
  });
  if (passOnExhaustion) {
    // The work proceeds; the unresolved comments ride into the next stage's
    // context as the gate's output.
    return {
      status: 'success',
      activityRecordIds: spent.recordIds,
      outputData: { gateExhausted: true, accumulated: spent.accumulated },
    };
  }
  return {
    status: 'blocked',
    activityRecordIds: spent.recordIds,
    parkOutcome: exhaustedParkOutcome(spent.noVerdict, spent.budget),
    outputData: null,
    errorMessage: [
      spent.noVerdict,
      `gate ${spent.budget}: ${String(spent.budget === 'checks' ? spent.counters?.checkFailures : spent.counters?.reviewRounds)} / ${String(spent.budget === 'checks' ? spent.counters?.checkAllowance : spent.counters?.roundAllowance)} exhausted${spent.mustFixOutstanding ? ' with must-fix comments outstanding' : ''}`,
    ]
      .filter((part) => part !== null)
      .join('; '),
  };
}

// Announces the escalation the first time it is seen, and reports whether it
// has now been announced. Once, ever, per gate: a repeated event would read
// as repeated escalations.
async function announceEscalation(
  state: GateCycleContext,
  cfg: GateCycleStepConfig,
  effective: EffectiveGateConfig,
  alreadyPublished: boolean,
  publishEventFn: PublishFn,
): Promise<boolean> {
  if (alreadyPublished || !effective.escalated) return alreadyPublished;
  await publishEventFn({
    type: 'cr.gate.escalated',
    correlationId: state.correlationId,
    changeRequestId: state.changeRequestId,
    ...(state.currentPhaseId !== null && { phaseId: state.currentPhaseId }),
    data: {
      producer: cfg.producerActivityType,
      reason: 'one_way_door',
      discardedDepth: effective.depth,
    },
  });
  return true;
}

interface EffectiveGateConfig {
  maxCycles: number;
  onExhausted: 'pass' | 'block';
  depth: string | null;
  escalated: boolean;
  // The assurance level this gate runs at (review-levels Phase 2). Derived
  // from durable step results and the gate's own revise outputs — never a
  // live lookup — and MONOTONIC: the max over everything hoisted so far, so
  // the same history always resolves to the same level.
  assurance: AssuranceLevel;
  // True when an operator pinned it. A pinned level is reported as-is and
  // never raised by a local bump, which is the whole point of an override.
  assurancePinned: boolean;
  // WHO reviews at that level — the whole mechanism. Falls back to the gate's
  // declared list, which is how every definition snapshot frozen before
  // `validators_by_level` existed keeps behaving exactly as it did.
  validators: [string, ...string[]];
}

// The cycle budget follows the ASSURANCE LEVEL (five-signal-design-triage
// Phase 3), not the design depth.
//
// `depth` used to answer four unrelated questions at once, and this was one of
// them: how much design a change needs is not the same question as how many
// review cycles it gets. The level already answers the second one — it is the
// max over what the change MOVES (a contract, a one-way door) and WHERE it
// lands — so a discount that was keyed on a model's one-word verdict is now
// keyed on the same signals that pick WHO reviews.
//
// L1 is the earned discount: two cycles that pass on exhaustion rather than
// three that block. Two, not one — at one cycle the producer never gets a
// revise turn, so the reviewer's comments were written for nobody, and since a
// must-fix vetoes the pass-through (`hasMustFix`) one cycle would park the
// change request on a human the first time a reviewer objected. Cycle 2 is
// that chance. A one-way door cannot reach L1 at all (`resolveGateAssurance`
// raises it to L3), so the old explicit "discard the discount" branch is now
// a property of the level rather than a special case beside it.
//
// A definition snapshot frozen BEFORE this change still carries
// `depth_overrides`, and those executions keep resolving through the old
// branch below — keyed on the frozen config, which cannot change mid-execution,
// so replay is unaffected and no `wf.patched` marker is needed. Delete
// `legacyDepthBudget` once no snapshot carrying `depth_overrides` can still be
// running.
function resolveEffectiveGateConfig(
  cfg: Extract<WorkflowStepRow, { kind: 'gate_cycle' }>['config'],
  state: GateCycleContext,
  reviseOutputs: (Record<string, unknown> | null)[],
): EffectiveGateConfig {
  const assurance = resolveGateAssurance(cfg, state, reviseOutputs);
  const base: EffectiveGateConfig = {
    maxCycles: cfg.maxCycles,
    // Stated on the step (Phase 10). A row frozen before the field existed
    // ran as `block`; it still does.
    onExhausted: cfg.onExhausted === 'pass' ? 'pass' : 'block',
    depth: null,
    escalated: false,
    assurance: assurance.level,
    assurancePinned: assurance.pinned,
    validators: validatorsFor(cfg, assurance.level),
  };
  const depthOverrides = cfg.depthOverrides;
  if (depthOverrides === undefined) return budgetFromAssurance(base, cfg);

  const sourceDepth = projectStepOutput(
    state.stepResults?.get(depthOverrides.sourceStep)?.outputData,
  )?.depth;
  const depth = typeof sourceDepth === 'string' ? sourceDepth : null;
  // Spelled out rather than indexed: only these two depths reach a gate at
  // all, and a step-output-derived key has no business in an index expression.
  if (depth !== 'minimal' && depth !== 'full') return base;
  const override =
    depth === 'minimal' ? depthOverrides.overrides.minimal : depthOverrides.overrides.full;
  if (override === undefined) return base;

  if (oneWayDoorSeen(state, reviseOutputs)) {
    return { ...base, depth, escalated: true };
  }
  return {
    ...base,
    maxCycles: override.maxCycles ?? cfg.maxCycles,
    onExhausted: override.onExhausted ?? base.onExhausted,
    depth,
    escalated: false,
  };
}

// A discountable L1 gate uses the frozen L1 budget and passes on exhaustion.
// `discountable` explicitly opts into that policy, including a gate whose stated
// exhaustion policy is block; must-fix findings still veto the pass.
function budgetFromAssurance(
  base: EffectiveGateConfig,
  cfg: GateCycleStepConfig,
): EffectiveGateConfig {
  if (base.assurance !== 1 || cfg.discountable !== true) return base;
  return { ...base, maxCycles: Math.min(base.maxCycles, l1MaxCyclesOf(cfg)), onExhausted: 'pass' };
}

// The level this gate runs at: the max over every level hoisted by a durable
// step result or by one of the producer's in-gate revise outputs, plus the
// local bump a one-way door earns.
//
// Monotonic and history-only, which is what keeps it replay-safe. The bump is
// a `max`, never an assignment: a gate that already resolved to L3 does not
// drop back because the local signal is weaker.
function resolveGateAssurance(
  cfg: GateCycleStepConfig,
  state: GateCycleContext,
  reviseOutputs: (Record<string, unknown> | null)[],
): ResolvedAssurance {
  const resolved = resolveAssurance(baseOutputs(cfg, state, reviseOutputs));
  // An operator's pin is an override; nothing raises it.
  if (resolved.pinned) return resolved;
  // An irreversible decision earns the top level, wherever it was recorded.
  return oneWayDoorSeen(state, reviseOutputs)
    ? { level: raiseAssurance(resolved.level, 3), pinned: false }
    : resolved;
}

// True when the producer's output — the initial one, or any in-gate revise —
// hoisted `oneWayDoor: true`. Read from durable step results and the gate's
// own revise outputs, never from a live lookup, and through the projection
// (`forWorkflow` first, a flat record's top level after).
function oneWayDoorSeen(
  state: GateCycleContext,
  reviseOutputs: (Record<string, unknown> | null)[],
): boolean {
  for (const result of state.stepResults?.values() ?? []) {
    if (projectStepOutput(result.outputData)?.oneWayDoor === true) return true;
  }
  return reviseOutputs.some((output) => projectStepOutput(output)?.oneWayDoor === true);
}

// Which reviewers run at this level. A gate with no `validatorsByLevel`
// answers with its declared list at every level — the behaviour every frozen
// snapshot recorded before the field existed, unchanged.
function validatorsFor(cfg: GateCycleStepConfig, level: AssuranceLevel): [string, ...string[]] {
  const byLevel = cfg.validatorsByLevel;
  if (byLevel === undefined) return cfg.validatorActivityTypes;
  // Spelled out: a level-derived key has no business in an index expression,
  // and naming the three makes the exhaustiveness visible.
  if (level === 1) return byLevel[1];
  if (level === 2) return byLevel[2];
  return byLevel[3];
}

// Every output the level may be read from, in the order the resolver folds
// them: the inherited base first (a phase gate's only view of the CR-level
// triage), then this workflow's own durable results, then the producer's
// in-gate revise turns. When `levelSource` names a step, that ONE result is
// the base instead of a scan — the same shape as `depth_overrides.source_step`.
function baseOutputs(
  cfg: GateCycleStepConfig,
  state: GateCycleContext,
  reviseOutputs: (Record<string, unknown> | null)[],
): (Record<string, unknown> | null)[] {
  const inherited = state.inheritedAssurance ?? null;
  const source =
    cfg.levelSource === undefined
      ? [...(state.stepResults?.values() ?? [])].map((result) => result.outputData)
      : [state.stepResults?.get(cfg.levelSource)?.outputData ?? null];
  return [inherited, ...source, ...reviseOutputs];
}

// The plan the phases step builds phases from: the most recent SUCCESSFUL
// output of a non-gate step, which is the release planner's (a gate's own
// result is a verdict about the producer's work, not the plan itself).
//
// It replaces the general `lastSuccessfulOutput` + `branch` machinery
// (architecture-review Phase 13): the interpreter has exactly one reader of
// an earlier step's output, and this is it. Same value the retired pair
// computed, so recorded histories replay unchanged.
export function plannerOutput(
  stepResults: Map<number, StepExecutionResult>,
  steps: readonly WorkflowStepRow[],
): Record<string, unknown> | null {
  const gateIndexes = new Set(
    steps.filter((step) => step.kind === 'gate_cycle').map((step) => step.stepIndex),
  );
  for (const index of [...stepResults.keys()].toSorted((a, b) => b - a)) {
    if (gateIndexes.has(index)) continue;
    const result = stepResults.get(index);
    if (result?.status === 'success' && result.outputData !== null) return result.outputData;
  }
  return null;
}

// The CR-level assurance level, re-encoded as the hoist shape a step result
// carries — so a phase gate folds it through exactly the same resolver as
// everything else, with no second code path for "the inherited one".
//
// Returns null when nothing upstream hoisted a level: the phase gate then
// resolves from its own results and the floor, which is the honest answer.
export function assuranceHoist(
  stepResults: Map<number, StepExecutionResult>,
): Record<string, unknown> | null {
  const resolved = resolveAssurance([...stepResults.values()].map((r) => r.outputData));
  const sawOne = [...stepResults.values()].some(
    (r) => hoistedAssuranceLevel(r.outputData) !== null,
  );
  if (!sawOne) return null;
  return { assuranceLevel: resolved.level, assuranceLevelPinned: resolved.pinned };
}

function explicitFlowVerdict(result: RawExecuteResult): boolean {
  if (result.status !== 'success') return true;
  const decision = readReviewerVerdict(result.outputData).decision;
  return (
    !!result.activityRecordId && (decision === 'approved' || isReviewRevision(result.outputData))
  );
}
