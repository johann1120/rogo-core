import type {
  CrActiveExecutionOwner,
  CrProgressPark,
  CrStateInput,
  CrStepKey,
} from '@rogo/api-schemas';
import * as wf from '@temporalio/workflow';
import {
  type FrozenSettings,
  frozenValue,
} from '../../../../platform/core/domain/settings/frozen.js';
import { VERIFICATION_BASE_RUN_START_TO_CLOSE_MS } from '../../../../platform/core/domain/settings/review-limits.js';
import {
  AGENT_STEP_HEARTBEAT_TIMEOUT_MS,
  AGENT_STEP_MAXIMUM_ATTEMPTS,
  AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS,
  PANEL_MEMBER_MAXIMUM_ATTEMPTS,
  SYSTEM_ACTIVITY_MAXIMUM_ATTEMPTS,
  SYSTEM_RETRY_BACKOFF_COEFFICIENT,
  SYSTEM_RETRY_INITIAL_INTERVAL_MS,
  SYSTEM_RETRY_MAXIMUM_INTERVAL_MS,
} from '../../../../platform/core/domain/settings/workflow.js';
import {
  describeTemporalFailure,
  type TemporalFailureDescription,
} from '../../../../shared/infrastructure/temporal/describe-temporal-failure.js';
import { validatorRoleOf } from '../../../core/domain/gate-validator-role.js';
import type { CrWorkflowInput } from '../../../core/domain/inputs.js';
import { skippedAtDepth, skipSourceOf, stepDepthOf } from '../../../core/domain/step-depth.js';
import { parkOfStepOutcome } from '../../../core/domain/step-park-outcome.js';
import type { StepExecutionResult, WorkflowStepRow } from '../../../core/domain/workflow.js';
import { stopParkCause } from '../../../core/next-actions/stop-park-cause.js';
import { continuesAcrossBudget } from '../../../core/pipeline/legacy-row-declarations.js';
import { DesignCorrectionRefusedError } from '../../../core/review-protocol/design-correction.js';
import { clearedStepPrefixes, clearRedoRounds } from '../../../core/state/clearing-scope.js';
import { resolveCorrectionReview } from '../../../core/state/design-correction-progress.js';
import { gateDispatchSummary } from '../../../core/state/gate-accounting.js';
import { clearFor, statusOf } from '../../../core/state/index.js';
import { startStep, stepEntry } from '../../../core/state/status.js';
import type { Activities } from '../activities/index.js';
import { assertActivityDispatchObserver, registerActivityDispatch } from './activity-dispatch.js';
import { BaseVerificationRun, isPlannerRow, PLANNER_ACTIVITY } from './base-verification-run.js';
import { checkpointActivities } from './checkpoint.js';
import { mapSavedVerdict } from './human-resolver.js';
import { advanceRounds, runPlacement } from './run-rounds.js';
import {
  type ExecuteFn,
  GATE_CONVERGENCE_PATCH,
  GATE_RESUME_REASKS_PATCH,
  GATE_RUNS_TO_MAX_PATCH,
  type HumanStepResolver,
  type PanelDeps,
  parkAttribution,
  runActivity,
  runGateCycle,
  stepFailureOf,
  TEST_DETERMINATION_PANEL_PATCH,
  VERIFICATION_REFRESH_PATCH,
  workflowPanelDeps,
} from './shared-steps.js';
import { installStateContinuations } from './state-continuations.js';
import {
  DesignCorrectionPending,
  incomingDesignCorrection,
  journalDesignCorrectionProgress,
  resumeDesignCorrection,
  retainDesignCorrection,
  retainEscapedDesignCorrection,
  reviewedDesignDeliveries,
} from './state-design-correction.js';
import { activityState, gateState } from './state-gate.js';
import { crStepKey, defineStep, entryOf, StateRuntime } from './state-runtime.js';
import { installStateUpdates } from './state-updates.js';
import { stopIndexOf } from './stop-point.js';
import {
  COMPLETION_INPUTS_PATCH,
  completionUpstreamOf,
  DOER_REVIEWER_UPSTREAM_PATCH,
  stepSourcesOf,
  upstreamOf,
} from './upstream.js';
import { retireV8Patches, v9Patch } from './v9-patches.js';
import { boundedText, workflowLog } from './workflow-log.js';
import {
  type CrWorkflowResult,
  RecordedActivityFailure,
  RedoRequested,
  SessionCapped,
} from './workflow-state.js';

type Execute = ExecuteFn;
function proxies(settings: FrozenSettings | null) {
  const attempts = frozenValue(settings, SYSTEM_ACTIVITY_MAXIMUM_ATTEMPTS);
  const retry = {
    initialInterval: frozenValue(settings, SYSTEM_RETRY_INITIAL_INTERVAL_MS),
    maximumInterval: frozenValue(settings, SYSTEM_RETRY_MAXIMUM_INTERVAL_MS),
    backoffCoefficient: frozenValue(settings, SYSTEM_RETRY_BACKOFF_COEFFICIENT),
    ...(attempts > 0 && { maximumAttempts: attempts }),
    nonRetryableErrorTypes: ['NonRetryable', 'DesignCorrectionPreparationError'],
  };
  const system = wf.proxyActivities<Activities>({ startToCloseTimeout: '15 seconds', retry });
  const cleanup = wf.proxyActivities<
    Pick<
      Activities,
      | 'prepareRedoFn'
      | 'cleanupCrWorktreeFn'
      | 'prepareDesignCorrectionFn'
      | 'earlyUpdateFn'
      | 'takeTargetFn'
      | 'recordBaseVerificationUnavailableFn'
    >
  >({
    startToCloseTimeout: '2 minutes',
    retry,
  });
  // The repository's checks on the base (early-lint 3.3): its own time limit, a heartbeat while the
  // commands run, one attempt, and a cancel that waits for the process group to be gone.
  const base = wf.proxyActivities<Pick<Activities, 'baseVerificationFn'>>({
    startToCloseTimeout: frozenValue(settings, VERIFICATION_BASE_RUN_START_TO_CLOSE_MS),
    heartbeatTimeout: frozenValue(settings, AGENT_STEP_HEARTBEAT_TIMEOUT_MS),
    retry: { maximumAttempts: 1 },
    cancellationType: wf.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  });
  const preview = wf.proxyActivities<Pick<Activities, 'stopFailedPreviewFn'>>({
    startToCloseTimeout: '30 minutes',
    retry,
  });
  const afterMerge = wf.proxyActivities<Pick<Activities, 'afterMergeFn'>>({
    startToCloseTimeout: '30 minutes',
    retry: { maximumAttempts: 1 },
  });
  const execute = wf.proxyActivities<Pick<Activities, 'executeActivityFn'>>({
    startToCloseTimeout: frozenValue(settings, AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS),
    heartbeatTimeout: frozenValue(settings, AGENT_STEP_HEARTBEAT_TIMEOUT_MS),
    retry: { maximumAttempts: frozenValue(settings, AGENT_STEP_MAXIMUM_ATTEMPTS) },
  });
  const member = wf.proxyActivities<Pick<Activities, 'executeActivityFn'>>({
    startToCloseTimeout: frozenValue(settings, AGENT_STEP_START_TO_CLOSE_TIMEOUT_MS),
    heartbeatTimeout: frozenValue(settings, AGENT_STEP_HEARTBEAT_TIMEOUT_MS),
    retry: { maximumAttempts: frozenValue(settings, PANEL_MEMBER_MAXIMUM_ATTEMPTS) },
    cancellationType: wf.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  });
  const combined = new Proxy(system, {
    get(target, property) {
      if (
        property === 'prepareRedoFn' ||
        property === 'cleanupCrWorktreeFn' ||
        property === 'prepareDesignCorrectionFn' ||
        property === 'earlyUpdateFn' ||
        property === 'takeTargetFn' ||
        property === 'recordBaseVerificationUnavailableFn'
      )
        return Reflect.get(cleanup, property) as unknown;
      if (property === 'stopFailedPreviewFn') return preview.stopFailedPreviewFn;
      if (property === 'afterMergeFn') return afterMerge.afterMergeFn;
      if (property === 'baseVerificationFn') return base.baseVerificationFn;
      return Reflect.get(target, property) as unknown;
    },
  });
  return { system: combined, execute: execute.executeActivityFn, member: member.executeActivityFn };
}

interface RunDeps {
  runtime: StateRuntime;
  system: Activities;
  execute: Execute;
  member: Execute;
  human: HumanStepResolver;
  panels: PanelDeps;
  publish: Parameters<typeof runGateCycle>[3];
  // The repository's checks on the base, beside the design steps (early-lint 3.4).
  base: BaseVerificationRun;
}

export async function v9CrWorkflow(input: CrWorkflowInput): Promise<CrWorkflowResult> {
  retireV8Patches();
  const raw = proxies(input.settings ?? null);
  const runtime = new StateRuntime(input, raw.system);
  const rootScope = wf.CancellationScope.current();
  runtime.onCancelAccepted = () => {
    rootScope.cancel();
  };
  const system = checkpointActivities(
    raw.system,
    runtime.checkpoint,
    () => runtime.state.executionEpoch,
    runtime.activityDelta,
  );
  const execute = executeWithWaiting(
    runtime,
    withRecordIdentity(runtime, recordFailedCall(raw.execute), system),
  );
  const member = withRecordIdentity(runtime, recordFailedCall(raw.member), system);
  installStateUpdates(runtime);
  installStateContinuations(runtime, system);
  // The run's first read (one-cr-store 8.3): its progress from the store, never from its input.
  await runtime.start();
  const publish: RunDeps['publish'] = async (event) => {
    runtime.change(() => {
      /* Reserve the deterministic event identity before publishing. */
    });
    await system.publishEventFn({
      ...event,
      eventId: `cr:${runtime.state.crId}:generation:${String(runtime.state.generation)}:seq:${String(runtime.state.seq)}:${event.type}`,
    });
  };
  const deps: RunDeps = {
    runtime,
    system,
    execute,
    member,
    publish,
    human: humanResolver(runtime),
    panels: workflowPanelDeps({
      resolve: system.resolvePanelsFn,
      executeMember: member,
      redoPending: () => runtime.pending('redo') !== undefined,
      checkpoint: runtime.checkpoint,
    }),
    base: new BaseVerificationRun(system, () => ({
      changeRequestId: runtime.state.crId,
      correlationId: runtime.state.correlationId,
    })),
  };
  try {
    await runBody(deps);
    await terminal(deps, 'completed');
  } catch (error) {
    if (error instanceof wf.ContinueAsNew) throw error;
    if (wf.isCancellation(error))
      await wf.CancellationScope.nonCancellable(() => terminal(deps, 'cancelled'));
    else {
      // The inner message, not the wrapper's "Activity task failed", and the step that failed
      // (failure-logging-and-diagnosis 2.1).
      const failure = describeTemporalFailure(error);
      wf.log.error('workflow.failed', {
        ...failure,
        changeRequestId: runtime.state.crId,
        correlationId: runtime.state.correlationId,
      });
      await terminal(deps, 'failed', failure.message, failure);
    }
  }
  const state = runtime.state;
  const finalStatus =
    state.lifecycle.kind === 'terminal' ? state.lifecycle.outcome : statusOf(state);
  workflowLog('info', 'workflow.finished', {
    changeRequestId: state.crId,
    finalStatus,
    generation: state.generation,
    phasesCompleted: state.phases.filter((phase) => phase.status === 'completed').length,
  });
  return {
    changeRequestId: state.crId,
    finalStatus,
    phasesCompleted: state.phases.filter((phase) => phase.status === 'completed').length,
  };
}

function recordFailedCall(execute: Execute): Execute {
  return async (call) => {
    try {
      return await execute(call);
    } catch (error) {
      // This wrapper is inside checkpointActivities: a failed checkpoint is never
      // mistaken for a failed execute call, and cancellation still unwinds intact.
      if (
        error instanceof wf.ActivityFailure &&
        !wf.isCancellation(error) &&
        call.recordId !== undefined
      )
        throw new RecordedActivityFailure(call.recordId, error);
      throw error;
    }
  };
}

function withRecordIdentity(
  runtime: StateRuntime,
  scheduled: Execute,
  system: Activities,
): Execute {
  return async (call, intent) => {
    if (intent !== undefined) assertActivityDispatchObserver();
    // Cover reservation/preallocation and the checkpoint gap as well as the running call.
    // A different human wait must not continue-as-new while this call is being prepared.
    runtime.activityDelta(1);
    const key = runtime.key;
    const recordId = wf.uuid4();
    const rows =
      runtime.state.position.phaseId === null
        ? runtime.input.definition.steps
        : runtime.input.phaseDefinition.steps;
    // The frozen row the call runs at: what its continuation reads (plan-review-on-the-shared-doer-
    // reviewer-base 5.1) and, for a gate's dispatch, its owner. Pure: no command.
    const row = rows.find((entry) => crStepKey(entry.id, runtime.state.position.phaseId) === key);
    const continuationOwner = continuationOwnerFor(runtime, call, key, recordId, row);
    const gateRow = intent === undefined ? undefined : row;
    if (
      intent !== undefined &&
      (gateRow?.kind !== 'gate_cycle' ||
        (intent.gateStepKey !== undefined && intent.gateStepKey !== key))
    ) {
      runtime.activityDelta(-1);
      throw new Error('gate dispatch intent has no matching frozen owner');
    }
    const owner = gateRow?.kind === 'gate_cycle' ? gateState(runtime, gateRow, key) : undefined;
    const observer =
      owner === undefined || intent === undefined
        ? undefined
        : registerActivityDispatch(recordId, {
            group: `${key}:${String(intent.physicalCycle)}`,
            prepare(input) {
              const budget = owner.budget();
              if (budget?.cycle !== intent.physicalCycle)
                throw new Error('gate dispatch budget changed physical owner');
              const parameters = input['parameters'];
              return {
                ...input,
                parameters: {
                  ...(typeof parameters === 'object' && parameters !== null ? parameters : {}),
                  gateBudget: gateDispatchSummary(budget, intent.kind === 'reviewer'),
                },
              };
            },
            scheduled() {
              if (intent.kind === 'reviewer') owner.reviewScheduled(intent.physicalCycle);
            },
          });
    try {
      if (intent?.kind === 'reviewer') await owner?.reserveReview(intent.physicalCycle);
      const prepared = await prepareExecutionInput(runtime, system, call, intent, gateRow);
      allocateExecution(runtime, call, key, recordId, continuationOwner);
      await runtime.checkpoint();
      const requested = {
        ...prepared,
        // The run and the round this record is an attempt in (activity-data-model 2.2), read off
        // the state the allocation just wrote: data on the activity's argument, never a command.
        ...runPlacement(runtime.state, runtime.implStepId, call.cycle),
        recordId,
        workflowExecutionEpoch: runtime.state.executionEpoch,
        ...(continuationOwner === undefined ? {} : { budgetContinuationOwner: continuationOwner }),
      };
      const completion = scheduled(requested);
      // Observe immediately: an activity may finish or fail while the charge checkpoint awaits.
      // silent-catch-ok: the observer is told; `completion` is awaited below with its failure
      void completion.catch(() => observer?.notScheduled());
      if (observer !== undefined) {
        const dispatched = await observer.dispatched;
        if (dispatched) await runtime.checkpoint();
      }
      return await completion;
    } finally {
      const last = observer?.close() ?? false;
      try {
        if (last && intent !== undefined)
          await owner?.retireUnusedReviewReservation(intent.physicalCycle);
      } finally {
        clearActiveExecution(runtime, key, recordId);
        runtime.activityDelta(-1);
      }
    }
  };
}

async function prepareExecutionInput(
  runtime: StateRuntime,
  system: Activities,
  call: Parameters<Execute>[0],
  intent: Parameters<Execute>[1],
  gateRow: WorkflowStepRow | undefined,
): Promise<Parameters<Execute>[0]> {
  const incoming = await incomingDesignCorrection(runtime, system, call);
  const prepared =
    entryOf(runtime.state.gates, runtime.key)?.findingProtocol === 2
      ? { ...incoming, parameters: { ...incoming.parameters, findingProtocol: 2 } }
      : incoming;
  // Upstream by id (plan-review-on-the-shared-doer-reviewer-base 3.1): read from the frozen rows and
  // CR state alone — no command, no state change — and defined only on a definition whose rows carry
  // their level, so the marker is asked only there, before the first command that differs (the
  // plan review's capture below). Every history recorded before it froze a definition without the
  // level fields: it never asks, and keeps the sequence below byte for byte.
  const query: Parameters<typeof upstreamOf>[0] = {
    state: runtime.state,
    definitions: { cr: runtime.input.definition.steps, phase: runtime.input.phaseDefinition.steps },
    stepKey: runtime.key,
    activityType: call.activityType,
    lastRevise: (gateKey) => runtime.gateRecordsOf(gateKey).reviseRecordIds.at(-1),
  };
  const sources = stepSourcesOf(query);
  const sourced = sources === undefined ? prepared : { ...prepared, stepSources: sources };
  const completion = completionUpstreamOf(query);
  if (completion !== undefined && wf.patched(COMPLETION_INPUTS_PATCH))
    return { ...sourced, ...completion, completionGeneration: runtime.state.generation };
  const handed = upstreamOf(query);
  if (handed !== undefined && wf.patched(DOER_REVIEWER_UPSTREAM_PATCH))
    return { ...sourced, ...handed };
  if (intent?.kind !== 'reviewer' || gateRow?.kind !== 'gate_cycle') return sourced;
  const reviewed = await reviewedDesignDeliveries(runtime, system, gateRow, intent.physicalCycle);
  return reviewed === undefined ? sourced : { ...sourced, reviewedDeliveries: reviewed };
}

// The budget-continuation owner of a call whose doer continues over a budget ceiling — read off the
// frozen row it runs at (`continuesAcrossBudget`: its doer's activity row, or the gate row for its
// producer's re-run), and on a row frozen before the field through the one legacy module, whose
// answer is the developer's, as every history recorded it.
function continuationOwnerFor(
  runtime: StateRuntime,
  call: Parameters<Execute>[0],
  key: CrStepKey,
  recordId: string,
  row: WorkflowStepRow | undefined,
): CrActiveExecutionOwner | undefined {
  if (!continuesAcrossBudget(row, call.activityType)) return undefined;
  return {
    workflowId: wf.workflowInfo().workflowId,
    changeRequestId: runtime.state.crId,
    generation: runtime.state.generation,
    executionEpoch: runtime.state.executionEpoch,
    stepKey: key,
    cycle: call.cycle ?? runtime.state.position.cycle,
    activityType: call.activityType,
    activityRecordId: recordId,
    seat: continuationSeat(call),
  };
}

function continuationSeat(call: Parameters<Execute>[0]): CrActiveExecutionOwner['seat'] {
  if (call.panel === undefined) return { kind: 'single', key: 'main' };
  if (call.panel.role === 'member') return { kind: 'panel_member', key: call.panel.key };
  return { kind: 'panel_consolidator', key: 'consolidator' };
}

function allocateExecution(
  runtime: StateRuntime,
  call: Parameters<Execute>[0],
  key: CrStepKey,
  recordId: string,
  owner: CrActiveExecutionOwner | undefined,
): void {
  runtime.change((state) => {
    if (!['verdict_wait', 'ask_wait'].includes(state.park?.kind ?? ''))
      state.position.activityType = call.activityType;
    const step = entryOf(state.steps, key);
    if (step !== undefined && owner !== undefined)
      step.activeExecutions = {
        ...step.activeExecutions,
        [recordId]: { owner, eligible: owner.seat.kind === 'single' },
      };
  });
  // The attempt is placed where it runs (its round, `runPlacement`); the progress names it nowhere
  // (8.4). A gate keeps it in the run's memory.
  runtime.noteGateRecord(key, recordId);
}

function clearActiveExecution(runtime: StateRuntime, key: CrStepKey, recordId: string): void {
  if (entryOf(entryOf(runtime.state.steps, key)?.activeExecutions, recordId) === undefined) return;
  runtime.change((state) => {
    const step = entryOf(state.steps, key);
    if (step?.activeExecutions === undefined) return;
    step.activeExecutions = Object.fromEntries(
      Object.entries(step.activeExecutions).filter(([id]) => id !== recordId),
    );
    if (Object.keys(step.activeExecutions).length === 0) delete step.activeExecutions;
  });
}

function executeWithWaiting(runtime: StateRuntime, scheduled: Execute): Execute {
  return async (call, intent) => {
    const slot = `${call.activityType}:cycle:${String(call.cycle ?? 1)}:${call.panel?.role === 'member' ? call.panel.key : 'main'}`;
    const key = runtime.key;
    const waiting = entryOf(entryOf(runtime.state.steps, key)?.waitingRefs, slot);
    if (waiting !== undefined && call.answerTo === undefined) {
      runtime.selectActivity(call.activityType);
      const saved = await runtime.load(waiting);
      return saved['executed'] as Awaited<ReturnType<Execute>>;
    }
    const executed = await scheduled(call, intent);
    if (executed.result.status === 'waiting') {
      const ref = await runtime.save('record_bundle', { executed });
      runtime.change((state) => {
        const step = entryOf(state.steps, key);
        if (step !== undefined) step.waitingRefs = { ...step.waitingRefs, [slot]: ref };
      });
    } else if (waiting !== undefined)
      runtime.change((state) => {
        const step = entryOf(state.steps, key);
        if (step?.waitingRefs !== undefined)
          step.waitingRefs = Object.fromEntries(
            Object.entries(step.waitingRefs).filter(([key]) => key !== slot),
          );
      });
    return executed;
  };
}

async function runBody(deps: RunDeps): Promise<void> {
  const { runtime } = deps;
  await runtime.checkpoint();
  for (;;) {
    try {
      await applyControls(deps);
      await paused(deps);
      await prepareCorrection(deps);
      await completePhases(deps);
      const next = nextStep(runtime);
      if (next === null) return;
      deps.base.start(plannerStepToCome(runtime));
      // A red or unavailable base parks the change request at the first boundary after it settles.
      await baseGate(deps);
      await runNext(deps, next.row, next.phaseId);
      await runtime.checkpoint();
      await runtime.continueIfSuggested();
    } catch (error) {
      if (!(error instanceof RedoRequested) && !(error instanceof DesignCorrectionPending))
        throw error;
    }
  }
}

// The Planner's step key while it has not succeeded (the base run's reason to run); null once it has,
// or when the definition has no Planner.
function plannerStepToCome(runtime: StateRuntime): string | null {
  const row = runtime.input.definition.steps.find(isPlannerRow);
  if (row === undefined) return null;
  const key = crStepKey(row.id);
  const planned = Object.entries(runtime.state.steps).some(
    ([stepKey, step]) =>
      stepKey.startsWith('cr/') &&
      step.activityType === PLANNER_ACTIVITY &&
      step.status === 'success',
  );
  return planned || entryOf(runtime.state.steps, key)?.status === 'success' ? null : key;
}

// The base gates the change request (_plans/base-verification-runs-the-developer-gate-checks.md
// 2.2–2.3): when its settled run asks for a park, the run parks — red for Restart only, unavailable
// for Resume, which runs the checks again and asks once more. The park says what the base run's
// stored fact says (`base-park.ts`) and points at the record that ran it. Nothing in a history
// before the gate (`parkDue` is null there).
async function baseGate(deps: RunDeps): Promise<void> {
  const { runtime } = deps;
  for (;;) {
    const due = deps.base.parkDue();
    if (due === null) return;
    const reasonRef = await runtime.save('event', {
      reason: due.message,
      baseVerification: { park: due.reason, activityRecordId: due.recordId },
    });
    await runtime.enterPark({
      ...parkOfStepOutcome({ kind: 'failure', reason: due.reason }),
      reasonRef,
      sourceRef: due.recordId === null ? null : { kind: 'activity_record', id: due.recordId },
    });
    // A redo (the Restart) leaves through `RedoRequested`; a Resume comes back here.
    await waitPark(deps);
    await paused(deps);
    await deps.base.again(plannerStepToCome(runtime));
  }
}

async function prepareCorrection(deps: RunDeps): Promise<void> {
  // A correction rewinds the design: the base run stops before its preparation touches the tree.
  if (deps.runtime.state.designCorrection?.stage === 'retained') await deps.base.stop();
  try {
    await resumeDesignCorrection(deps.runtime, deps.system);
  } catch (error) {
    const refused =
      error instanceof DesignCorrectionRefusedError ||
      (error instanceof wf.ActivityFailure &&
        error.cause instanceof wf.ApplicationFailure &&
        error.cause.type === 'DesignCorrectionPreparationError');
    if (!refused) throw error;
    const row = deps.runtime.input.definition.steps.find(
      (candidate) => crStepKey(candidate.id) === deps.runtime.key,
    );
    if (row === undefined) throw error;
    const described = describeTemporalFailure(error);
    await parkResult(deps, row, {
      status: 'blocked',
      activityRecordIds: [],
      outputData: { designCorrectionUnavailable: true },
      errorMessage: described.message,
      failure: stepFailureOf(
        described,
        row.activityType ?? described.activityType ?? 'prepareDesignCorrectionFn',
        described.message,
      ),
    });
    await waitPark(deps);
  }
}

async function releasedAtCurrentStep(deps: RunDeps, key: string): Promise<boolean> {
  if (await waitPark(deps)) return false;
  await paused(deps);
  const next = nextStep(deps.runtime);
  return next !== null && deps.runtime.key === key && crStepKey(next.row.id, next.phaseId) === key;
}

async function updateAfterPhases(
  deps: RunDeps,
  row: WorkflowStepRow,
  phaseId: string | null,
): Promise<void> {
  const { runtime } = deps;
  // The last phase's completion is a boundary too: refresh before the first CR-level step
  // after implementation, so work landing during the final phase is taken in before review.
  const prior =
    phaseId === null
      ? runtime.input.definition.steps.at(
          runtime.input.definition.steps.findIndex((step) => step.id === row.id) - 1,
        )
      : undefined;
  const lastPhase = runtime.state.phases.at(-1);
  if (
    prior?.kind === 'child_workflow' &&
    lastPhase?.status === 'completed' &&
    wf.patched(DISPATCH_EARLY_UPDATE_PATCH)
  ) {
    await updateBeforePhase(deps, lastPhase.id);
  }
}

async function runNext(deps: RunDeps, row: WorkflowStepRow, phaseId: string | null): Promise<void> {
  const { runtime } = deps;
  if (phaseId === null && (await skippedAtTriageDepth(runtime, row))) return;
  const key = crStepKey(row.id, phaseId);
  const { afterPark, restore } = stepEntry(runtime.state, key);
  if (restore && wf.patched('restored-step-entry-v1') && !(await releasedAtCurrentStep(deps, key)))
    return;
  enterStep(runtime, row, phaseId);
  await (phaseId === null ? stopPoint(deps, row) : startPhase(deps, phaseId));
  await updateAfterPhases(deps, row, phaseId);
  if (row.kind === 'child_workflow') {
    await phases(deps, row);
    return;
  }
  if (stepEntry(runtime.state, key).wait && (await waitPark(deps))) return;
  await paused(deps);
  if (runtime.key !== crStepKey(row.id, phaseId)) return;
  if (phaseId === null && isPlannerRow(row) && deps.base.started) {
    // The Planner's position reaches the store first: a base run still waiting for a slot gives
    // up in a history before the gate, else is waited for; one running finishes. A red or
    // unavailable base parks here at the latest — the backstop of the boundary in `runBody`.
    await runtime.checkpoint();
    await deps.base.settled();
    await baseGate(deps);
  }
  // A doer ahead of the build takes the latest target branch in before it runs (take-target):
  // asked before every CR-level activity row, answered by the activity's own declaration. Never
  // inside a gate: a reviewer judges the tree its doer delivered on.
  await takeTargetBefore(deps, row, phaseId);
  await runtime.hydrate();
  const result = await executeStep(deps, row, afterPark);
  logStepFinished(runtime, row, result);
  if (result.status === 'success' && runtime.state.park !== null)
    runtime.change((state) => {
      state.park = null;
    });
  await runtime.retainResult(runtime.key, result);
  await finishStep(deps, row, result);
}

async function executeStep(
  deps: RunDeps,
  row: Exclude<WorkflowStepRow, { kind: 'child_workflow' }>,
  afterPark: boolean,
): Promise<StepExecutionResult> {
  const { runtime, execute, system } = deps;
  try {
    const context = activityState(runtime, row);
    if (row.kind === 'gate_cycle') {
      context.findingProtocol = () => wf.patched('gate-finding-protocol-v2');
      if (afterPark)
        context.resumedPark = { reasksChecks: () => wf.patched(GATE_RESUME_REASKS_PATCH) };
      context.rejectedDesignRound = (cycle, rejected) =>
        retainDesignCorrection(runtime, system, row, cycle, rejected);
      // The convergence rule's own marker (verified-review-cycle 8.3), asked by the gate only
      // where the rule would ask the person; its checkpoint read is an activity.
      context.convergence = {
        patched: () => wf.patched(GATE_CONVERGENCE_PATCH),
        // The ask retired (prod nexus-pipeline CR-3): revise to the round budget.
        runsToMax: () => wf.patched(GATE_RUNS_TO_MAX_PATCH),
        checkpoints: (recordId) =>
          system.convergenceCheckpointsFn({
            changeRequestId: runtime.state.crId,
            correlationId: runtime.state.correlationId,
            recordId,
          }),
      };
    }
    if (row.kind === 'activity') return await executePlain(deps, row, context);
    const result = await runGateCycle(
      context,
      row,
      execute,
      deps.publish,
      deps.human,
      (id) => (id === VERIFICATION_REFRESH_PATCH ? wf.patched(id) : v9Patch(id)),
      deps.panels,
    );
    if (result.status === 'success') {
      runtime.change((state) => {
        resolveCorrectionReview(
          state,
          runtime.key,
          row.config.validatorActivityTypes.filter(
            (type) => validatorRoleOf(row.config, type) === 'reviewer',
          ),
        );
      });
      // The design gates' escapes still owed a correction go to one now (verified-review-cycle
      // 7.2); nothing on a round whose captured bundle holds none.
      await retainEscapedDesignCorrection(runtime, system, row);
    }
    return result;
  } catch (error) {
    if (error instanceof DesignCorrectionRefusedError)
      return {
        status: 'blocked',
        activityRecordIds: [],
        outputData: { designCorrectionUnavailable: true },
        parkOutcome: { kind: 'failure', reason: 'design_correction' },
        errorMessage: error.message,
      };
    if (!(error instanceof SessionCapped)) throw error;
    const sessionEndReason = error.message;
    await system.cancelOpenTicketsFn({
      correlationId: runtime.state.correlationId,
      changeRequestId: runtime.state.crId,
      scope: {
        phaseId: error.slot.phaseId,
        activityType: error.slot.activityType,
        stepKey: error.slot.stepKey ?? '',
      },
      reason: sessionEndReason,
    });
    return {
      status: 'blocked',
      activityRecordIds: [],
      outputData: null,
      errorMessage: sessionEndReason,
      parkOutcome: {
        kind: 'failure',
        reason: error.reason === 'gate_defect' ? 'gate_defect' : 'session_cap',
      },
    };
  }
}

async function finishStep(
  deps: RunDeps,
  row: WorkflowStepRow,
  result: StepExecutionResult,
): Promise<void> {
  if (result.status !== 'blocked' && result.status !== 'failed') return;
  if (
    result.steppedIn === undefined &&
    result.budgetContinuationStop === undefined &&
    result.outputData?.['designCorrectionUnavailable'] !== true &&
    result.baseCheckFailure === undefined &&
    row.kind === 'gate_cycle' &&
    row.config.onBlock === 'fail'
  )
    throw new Error(result.errorMessage ?? 'review gate blocked');
  await parkResult(deps, row, result);
  await waitPark(deps);
}

async function executePlain(
  deps: RunDeps,
  row: Extract<WorkflowStepRow, { kind: 'activity' }>,
  context: ReturnType<typeof activityState>,
): Promise<StepExecutionResult> {
  let lease = false;
  if (row.activityType === 'preview_deploy') {
    try {
      lease = await previewLease(deps);
    } catch (error) {
      if (
        wf.isCancellation(error) ||
        error instanceof RedoRequested ||
        error instanceof wf.ContinueAsNew
      )
        throw error;
      const described = describeTemporalFailure(error);
      return {
        status: 'failed',
        activityRecordIds: [],
        outputData: null,
        errorMessage: `waiting for a preview lease: ${described.message}`,
        failure: stepFailureOf(described, row.activityType, described.message),
      };
    }
  }
  // The closer lands, or not, on the decision the workflow kept from integration_review's raw
  // result — never on the activity record, which the reconciler projects after the signal (prod
  // nexus-pipeline CR-5). No integration_review in the definition: told `none`, as before.
  if (row.activityType === 'cr_closer')
    context.toldParameters = {
      integration: deps.runtime.integrationDecision() ?? { kind: 'none' },
    };
  const result = await runActivity(
    context,
    row,
    deps.execute,
    deps.human,
    plainStepPatch,
    deps.panels,
  );
  if (result.status === 'failed' && lease) await stopFailedPreview(deps);
  return result;
}
function plainStepPatch(id: string): boolean {
  return id === TEST_DETERMINATION_PANEL_PATCH ? wf.patched(id) : v9Patch(id);
}

async function stopFailedPreview(deps: RunDeps): Promise<void> {
  try {
    await deps.system.stopFailedPreviewFn({
      changeRequestId: deps.runtime.state.crId,
      correlationId: deps.runtime.state.correlationId,
    });
  } catch (error) {
    if (wf.isCancellation(error)) throw error;
    wf.log.warn('preview_deploy failed: preview stop failed, lease kept', {
      changeRequestId: deps.runtime.state.crId,
      correlationId: deps.runtime.state.correlationId,
      ...describeTemporalFailure(error),
    });
  }
}

// The marker for a step not run at the triage's depth (design-levels-adoption 9.1): the detailed
// design and its review at `minimal`. Asked only where the row names a skip AND the triage's depth
// is one it names, so a history in which no step is skipped — every history recorded before it
// (their frozen rows name no skip) and every `full` one since — records no marker and replays
// untouched. Never delete it; retire it with `deprecatePatch` once no history before it can run.
export const MINIMAL_SKIPS_DETAIL_PATCH = 'minimal-skips-detailed-design';

// A CR step its row says is not run at the triage's depth is marked `skipped`, never entered: no
// record, no status of its own, the stop point and the next step see it as passed. Decided once,
// on the pending step, from the triage's recorded output — a redo that clears the step decides
// again on the depth the triage then holds.
async function skippedAtTriageDepth(runtime: StateRuntime, row: WorkflowStepRow): Promise<boolean> {
  const source = skipSourceOf(row);
  if (source === null) return false;
  const key = crStepKey(row.id);
  if ((entryOf(runtime.state.steps, key)?.status ?? 'pending') !== 'pending') return false;
  await runtime.hydrate();
  const depth = stepDepthOf(runtime.resultMap(null).get(source)?.outputData);
  if (!skippedAtDepth(row, depth) || !wf.patched(MINIMAL_SKIPS_DETAIL_PATCH)) return false;
  runtime.noteCheckpoint('step.skipped');
  runtime.change((state) => {
    defineStep(state, row, null);
    const step = entryOf(state.steps, key);
    if (step === undefined) throw new Error(`unknown step ${key}`);
    step.status = 'skipped';
  });
  workflowLog('info', 'step.skipped', {
    changeRequestId: runtime.state.crId,
    stepKey: key,
    stepKind: row.kind,
    stepActivityType:
      row.kind === 'gate_cycle' ? row.config.producerActivityType : row.activityType,
    stepIndex: row.stepIndex,
    depth,
  });
  return true;
}

function nextStep(runtime: StateRuntime): { row: WorkflowStepRow; phaseId: string | null } | null {
  for (const row of runtime.input.definition.steps) {
    const key = crStepKey(row.id);
    if (['success', 'skipped'].includes(entryOf(runtime.state.steps, key)?.status ?? 'pending'))
      continue;
    if (row.kind === 'child_workflow' && runtime.state.phases.length > 0) {
      const phase = nextPhaseStep(runtime);
      if (phase !== null) return phase;
    }
    return { row, phaseId: null };
  }
  return null;
}

function nextPhaseStep(runtime: StateRuntime): { row: WorkflowStepRow; phaseId: string } | null {
  for (const phase of runtime.state.phases) {
    if (phase.status === 'completed') continue;
    const row = runtime.input.phaseDefinition.steps.find(
      (step) =>
        !['success', 'skipped'].includes(
          entryOf(runtime.state.steps, crStepKey(step.id, phase.id))?.status ?? 'pending',
        ),
    );
    if (row !== undefined) return { row, phaseId: phase.id };
  }
  return null;
}

function enterStep(runtime: StateRuntime, row: WorkflowStepRow, phaseId: string | null): void {
  const key = crStepKey(row.id, phaseId);
  if (runtime.state.park !== null) return;
  const priorStatus = entryOf(runtime.state.steps, key)?.status ?? 'pending';
  runtime.noteCheckpoint('step.entered');
  runtime.change((state) => {
    defineStep(state, row, phaseId);
    const step = startStep(state, key);
    if (phaseId === null)
      state.position = {
        crStepKey: key,
        crStepIndex: row.stepIndex,
        phaseId: null,
        phaseIndex: -1,
        phaseStepKey: null,
        phaseStepIndex: -1,
        activityType: step.activityType,
        cycle: step.cycle,
        gateAt: entryOf(state.gates, key)?.at ?? null,
      };
    else {
      const owner = runtime.input.definition.steps.find((step) => step.kind === 'child_workflow');
      if (owner === undefined) throw new Error('phase has no CR owner');
      state.position = {
        crStepKey: crStepKey(owner.id),
        crStepIndex: owner.stepIndex,
        phaseId,
        phaseIndex: state.phases.findIndex((phase) => phase.id === phaseId),
        phaseStepKey: key,
        phaseStepIndex: row.stepIndex,
        activityType: step.activityType,
        cycle: entryOf(state.gates, key)?.cycle ?? step.cycle,
        gateAt: entryOf(state.gates, key)?.at ?? null,
      };
    }
  });
  workflowLog('info', 'step.entered', {
    changeRequestId: runtime.state.crId,
    stepKey: key,
    stepKind: row.kind,
    stepActivityType: runtime.state.position.activityType,
    stepIndex: row.stepIndex,
    phaseId,
    cycle: runtime.state.position.cycle,
    retries: entryOf(runtime.state.counters, key)?.retries ?? 0,
    priorStatus,
  });
}

// The step's outcome (run-logging 4.1): what it ended as and why, never its output.
function logStepFinished(
  runtime: StateRuntime,
  row: WorkflowStepRow,
  result: StepExecutionResult,
): void {
  workflowLog('info', 'step.finished', {
    changeRequestId: runtime.state.crId,
    stepKey: runtime.key,
    stepKind: row.kind,
    stepActivityType:
      result.failure?.activityType ?? row.activityType ?? runtime.state.position.activityType,
    cycle: runtime.state.position.cycle,
    status: result.status,
    activityRecordIds: result.activityRecordIds.slice(-5),
    recordCount: result.activityRecordIds.length,
    ...(result.errorMessage !== undefined && { errorMessage: boundedText(result.errorMessage) }),
    ...(result.failure !== undefined && {
      failureType: result.failure.type,
      failureKind: result.failure.failureKind,
    }),
    ...(result.interrupted !== undefined && { interruptedCause: result.interrupted.cause }),
    ...(result.steppedIn !== undefined && { steppedIn: true }),
    ...(result.baseCheckFailure !== undefined && { baseCheckFailure: result.baseCheckFailure }),
    ...(result.budgetContinuationStop !== undefined && {
      budgetContinuationStop: result.budgetContinuationStop.kind,
    }),
  });
}

async function startPhase(deps: RunDeps, phaseId: string): Promise<void> {
  const { runtime, system } = deps;
  const phase = runtime.state.phases.find((candidate) => candidate.id === phaseId);
  if (phase === undefined || phase.status === 'in_progress') return;
  if (wf.patched(DISPATCH_EARLY_UPDATE_PATCH)) await updateBeforePhase(deps, phaseId);
  const from = phase.status;
  runtime.noteCheckpoint('phase.started');
  runtime.change((state) => {
    const candidate = state.phases.find((current) => current.id === phaseId);
    if (candidate !== undefined) candidate.status = 'in_progress';
  });
  workflowLog('info', 'phase.started', {
    changeRequestId: runtime.state.crId,
    phaseId,
    phaseNumber: phase.number,
    from,
  });
  await system.transitionPhaseStateFn({
    correlationId: runtime.state.correlationId,
    phaseId,
    expectedFrom: from,
    toStatus: 'in_progress',
  });
  await deps.publish({
    type: 'cr.phase.started',
    changeRequestId: runtime.state.crId,
    correlationId: runtime.state.correlationId,
    phaseId,
    data: { phaseNumber: phase.number, phaseName: phase.name, phaseDescription: phase.description },
  });
}

// Old histories keep their command sequence. New runs refresh only at a cooperative phase
// boundary, before any next-phase activity starts. A conflict uses the usual Resume/Redo park.
export const DISPATCH_EARLY_UPDATE_PATCH = 'dispatch-early-update';

async function updateBeforePhase(deps: RunDeps, phaseId: string): Promise<void> {
  const { runtime, system } = deps;
  for (;;) {
    const update = await system.earlyUpdateFn({
      changeRequestId: runtime.state.crId,
      correlationId: runtime.state.correlationId,
      phaseId,
    });
    if (update.kind !== 'blocked') return;
    await parkOnBase(deps, update);
  }
}

// Before a doer ahead of the build (take-target). A branch that cannot take its target parks the
// step on why, Resume asks again; git failing is retried by the activity's own policy.
export const TAKE_TARGET_PATCH = 'take-target-before-doer';

async function takeTargetBefore(
  deps: RunDeps,
  row: WorkflowStepRow,
  phaseId: string | null,
): Promise<void> {
  if (phaseId !== null || row.kind !== 'activity' || !wf.patched(TAKE_TARGET_PATCH)) return;
  const { runtime, system } = deps;
  const { activityType } = row;
  for (;;) {
    const taken = await system.takeTargetFn({
      changeRequestId: runtime.state.crId,
      correlationId: runtime.state.correlationId,
      activityType,
    });
    if (taken.kind !== 'blocked') return;
    await parkOnBase(deps, {
      reason: taken.reason,
      baseCheckFailure: 'unchecked',
      baseConflictId: null,
    });
  }
}

// A branch update that could not be made parks the step on its reason; Resume or Redo goes on.
async function parkOnBase(
  deps: RunDeps,
  blocked: {
    reason: string;
    baseCheckFailure: 'conflict' | 'unchecked';
    baseConflictId: string | null;
  },
): Promise<void> {
  const { runtime } = deps;
  const reasonRef = await runtime.save('event', {
    reason: blocked.reason,
    baseCheckFailure: blocked.baseCheckFailure,
  });
  await runtime.enterPark({
    kind: 'error',
    cause: {
      kind: blocked.baseCheckFailure === 'conflict' ? 'validation' : 'infrastructure',
      code: blocked.baseCheckFailure === 'conflict' ? 'base_conflict' : 'base_unchecked',
    },
    reasonRef,
    allowedInputs: ['resume', 'redo'],
    sourceRef:
      blocked.baseConflictId === null
        ? null
        : { kind: 'base_conflict', id: blocked.baseConflictId },
  });
  await waitPark(deps);
  await paused(deps);
}

async function completePhases(deps: RunDeps): Promise<void> {
  const { runtime, system } = deps;
  for (const phase of runtime.state.phases) {
    if (
      phase.status === 'completed' ||
      !runtime.input.phaseDefinition.steps.every((step) =>
        ['success', 'skipped'].includes(
          entryOf(runtime.state.steps, crStepKey(step.id, phase.id))?.status ?? 'pending',
        ),
      )
    )
      continue;
    runtime.noteCheckpoint('phase.completed');
    runtime.change((state) => {
      const candidate = state.phases.find((current) => current.id === phase.id);
      if (candidate !== undefined) candidate.status = 'completed';
    });
    logPhaseCompleted(runtime, phase);
    await system.transitionPhaseStateFn({
      correlationId: runtime.state.correlationId,
      phaseId: phase.id,
      expectedFrom: phase.status,
      toStatus: 'completed',
    });
    await deps.publish({
      type: 'cr.phase.completed',
      changeRequestId: runtime.state.crId,
      correlationId: runtime.state.correlationId,
      phaseId: phase.id,
      data: {},
    });
  }
}

async function phases(deps: RunDeps, row: WorkflowStepRow): Promise<void> {
  const { runtime, system } = deps;
  if (runtime.state.phases.length === 0) {
    const planner = Object.entries(runtime.state.steps).find(
      ([key, step]) =>
        key.startsWith('cr/') &&
        step.activityType === 'release_planner' &&
        step.status === 'success',
    );
    // The planner's accepted attempt (8.4), never the last id of a list.
    const recordId = planner?.[1].deliveryRecordRef?.id;
    if (recordId === undefined) throw new Error('no surviving designated release planner record');
    await runtime.hydrate();
    // The planner's whole output is loaded inside the activity, never sent from here
    // (_plans/raise-temporal-limits.md, Phase 4). The hydrate above stays: it is a command.
    const rows = await system.synthesizePhasesFn({
      changeRequestId: runtime.state.crId,
      correlationId: runtime.state.correlationId,
      producer: { activityRecordId: recordId, resultRef: planner?.[1].resultRef ?? null },
    });
    runtime.change((state) => {
      state.phases = rows.map((phase) => ({
        id: phase.id,
        number: phase.phaseNumber,
        name: phase.phaseName,
        description: phase.description,
        status: 'pending',
      }));
      for (const phase of rows)
        for (const step of runtime.input.phaseDefinition.steps) defineStep(state, step, phase.id);
    });
    workflowLog('info', 'phase.synthesized', {
      changeRequestId: runtime.state.crId,
      count: rows.length,
      plannerRecordId: recordId,
      phaseIds: rows.map((phase) => phase.id),
    });
  }
  for (const phase of runtime.state.phases) {
    if (phase.status === 'completed') continue;
    const completed = runtime.input.phaseDefinition.steps.every((step) =>
      ['success', 'skipped'].includes(
        entryOf(runtime.state.steps, crStepKey(step.id, phase.id))?.status ?? 'pending',
      ),
    );
    if (!completed) return;
    runtime.noteCheckpoint('phase.completed');
    runtime.change((state) => {
      const current = state.phases.find((candidate) => candidate.id === phase.id);
      if (current !== undefined) current.status = 'completed';
    });
    logPhaseCompleted(runtime, phase);
    await system.transitionPhaseStateFn({
      correlationId: runtime.state.correlationId,
      phaseId: phase.id,
      expectedFrom: phase.status,
      toStatus: 'completed',
    });
    await deps.publish({
      type: 'cr.phase.completed',
      changeRequestId: runtime.state.crId,
      correlationId: runtime.state.correlationId,
      phaseId: phase.id,
      data: {},
    });
  }
  await runtime.retainResult(crStepKey(row.id), {
    status: 'success',
    activityRecordIds: [],
    outputData: null,
  });
  runtime.change((state) => {
    state.position.phaseId = null;
    state.position.phaseIndex = -1;
    state.position.phaseStepKey = null;
    state.position.phaseStepIndex = -1;
  });
}

function logPhaseCompleted(runtime: StateRuntime, phase: { id: string; number: number }): void {
  workflowLog('info', 'phase.completed', {
    changeRequestId: runtime.state.crId,
    phaseId: phase.id,
    phaseNumber: phase.number,
  });
}

async function applyControls(deps: RunDeps): Promise<void> {
  const { runtime } = deps;
  await journalDesignCorrectionProgress(runtime);
  for (;;) {
    if (await discardStaleInput(runtime)) continue;
    const stepped = runtime.pending('step_in');
    if (stepped !== undefined) {
      await runtime.consume(stepped);
      continue;
    }
    const input = runtime.state.inputs.find((entry) =>
      ['pause', 'unpause', 'cancel', 'redo'].includes(entry.kind),
    );
    if (input === undefined) return;
    if (input.kind === 'cancel') {
      workflowLog('info', 'cr.cancel', {
        changeRequestId: runtime.state.crId,
        inputId: input.id,
        stepKey: runtime.state.position.phaseStepKey ?? runtime.state.position.crStepKey,
      });
      throw new wf.CancelledFailure('cancelled by operator');
    }
    if (input.kind === 'pause' || input.kind === 'unpause') {
      runtime.noteCheckpoint(input.kind);
      applyPauseControl(runtime, input);
      workflowLog('info', 'cr.pause', {
        changeRequestId: runtime.state.crId,
        action: input.kind,
        inputId: input.id,
        paused: runtime.state.control.paused,
        stepKey: runtime.state.position.phaseStepKey ?? runtime.state.position.crStepKey,
      });
      await runtime.consumeApplied(input);
      continue;
    }
    if (input.kind === 'redo') await applyRedo(deps, input);
  }
}

function applyPauseControl(
  runtime: StateRuntime,
  input: Extract<CrStateInput, { kind: 'pause' | 'unpause' }>,
): void {
  runtime.state = clearFor(
    runtime.state,
    input.kind === 'pause'
      ? { kind: 'pause', inputId: input.id, at: new Date(Date.now()).toISOString() }
      : { kind: 'unpause', inputId: input.id },
  ).state;
}

async function applyRedo(
  deps: RunDeps,
  input: Extract<CrStateInput, { kind: 'redo' }>,
): Promise<void> {
  const { runtime, system } = deps;
  const target = entryOf(runtime.state.steps, input.targetStepKey);
  if (target === undefined) throw new Error('redo target is not in frozen pipeline');
  const prior = runtime.state;
  const cleared = clearFor(prior, {
    kind: 'redo',
    targetStepKey: input.targetStepKey,
    inputId: input.id,
  });
  const phaseEffects = {
    supersededPhaseIds: cleared.effects.supersededPhaseIds,
    resetPhaseIds: cleared.effects.resetPhaseIds,
    owner: {
      requestId: input.requestId,
      generation: cleared.state.generation,
      executionEpoch: cleared.state.executionEpoch,
      seq: cleared.state.seq,
      targetStepKey: input.targetStepKey,
    },
  };
  runtime.noteCheckpoint('redo');
  const clearStepPrefixes = clearedStepPrefixes(prior, cleared.effects.invalidatedStepKeys);
  if (wf.patched('redo-clears-work-v1')) {
    clearRedoRounds(cleared.state, clearStepPrefixes);
  } else {
    advanceRounds(prior, cleared.state, runtime.implStepId, { redoRequestId: input.requestId });
  }
  runtime.state = cleared.state;
  workflowLog('info', 'cr.redo', {
    changeRequestId: runtime.state.crId,
    inputId: input.id,
    requestId: input.requestId,
    targetStepKey: input.targetStepKey,
    generation: cleared.state.generation,
    supersededPhaseIds: cleared.effects.supersededPhaseIds,
    resetPhaseIds: cleared.effects.resetPhaseIds,
  });
  await runtime.checkpoint();
  await system.cancelOpenTicketsFn({
    changeRequestId: runtime.state.crId,
    correlationId: runtime.state.correlationId,
    scope: 'all',
    reason: 'superseded by operator redo',
  });
  const phaseId = input.targetStepKey.startsWith('phase:')
    ? input.targetStepKey.slice(6, input.targetStepKey.indexOf('/'))
    : null;
  // The redo resets the worktree: the base run is cancelled and gone first.
  await deps.base.stop();
  await system.prepareRedoFn({
    changeRequestId: runtime.state.crId,
    correlationId: runtime.state.correlationId,
    stepIndex: target.stepIndex,
    phaseId,
    clearStepPrefixes,
    phaseEffects,
  });
  await runtime.consumeApplied(input);
  throw new RedoRequested();
}

async function discardStaleInput(runtime: StateRuntime): Promise<boolean> {
  const stale = runtime.state.inputs.find(
    // Only park-specific answers expire with the park. These CR-wide controls have
    // already passed live admission and still apply at the next cooperative boundary.
    (input) =>
      !['pause', 'unpause', 'cancel', 'redo'].includes(input.kind) &&
      input.parkId !== (runtime.state.park?.id ?? null),
  );
  if (stale !== undefined) {
    workflowLog('info', 'cr.input.discarded', {
      changeRequestId: runtime.state.crId,
      inputId: stale.id,
      inputKind: stale.kind,
      reason: 'park_mismatch',
      inputParkId: stale.parkId,
      parkId: runtime.state.park?.id ?? null,
    });
    runtime.change((state) => {
      state.inputs = state.inputs.filter((input) => input.id !== stale.id);
      state.rejected = [
        ...state.rejected,
        {
          inputId: stale.id,
          source: stale.source,
          reason: 'park_mismatch' as const,
          atSeq: state.seq + 1,
        },
      ].slice(-20);
    });
    await runtime.consumeApplied(stale, {
      accepted: false,
      inputId: stale.id,
      generation: runtime.state.generation,
      seq: runtime.state.seq,
      reason: 'park_mismatch',
    });
    return true;
  }

  return false;
}

async function paused(deps: RunDeps): Promise<void> {
  await applyControls(deps);
  while (deps.runtime.state.control.paused) {
    await deps.runtime.condition(() =>
      deps.runtime.state.inputs.some((input) => ['unpause', 'cancel', 'redo'].includes(input.kind)),
    );
    await applyControls(deps);
  }
}

async function parkResult(
  deps: RunDeps,
  row: WorkflowStepRow,
  result: StepExecutionResult,
): Promise<void> {
  const { runtime } = deps;
  if (runtime.state.park !== null)
    runtime.change((state) => {
      state.park = null;
    });
  const gate = entryOf(runtime.state.gates, runtime.key);
  const reasonRef = await runtime.save('event', {
    reason: result.errorMessage ?? 'step blocked',
    // What kind of failure it was (failure-logging-and-diagnosis 2.2): the reason's text is
    // unchanged, this is where the rest is read.
    ...(result.failure !== undefined && { failure: result.failure }),
    output: result.outputData,
    interrupted: result.interrupted ?? null,
    ...(result.baseCheckFailure !== undefined && { baseCheckFailure: result.baseCheckFailure }),
    ...(result.budgetContinuationStop !== undefined && {
      budgetContinuationStop: result.budgetContinuationStop,
    }),
    ...(row.kind === 'activity' &&
      row.activityType === 'phase_closer' &&
      result.outputData?.['statusesReadable'] !== undefined && {
        closer: {
          activityRecordId: result.activityRecordIds.at(-1),
          steps: result.outputData['blockedSteps'],
          statusesReadable: result.outputData['statusesReadable'],
        },
      }),
  });
  const attribution =
    result.failure !== undefined && wf.patched('failed-dispatch-owner-v1')
      ? parkAttribution(result)
      : { activityType: undefined, recordIds: result.failedRecordIds ?? result.activityRecordIds };
  const decision = wf.patched('typed-step-park-outcome')
    ? parkOfStepOutcome(result.parkOutcome ?? { kind: 'failure', reason: 'unknown' })
    : legacyParkDecision(row, result, gate?.outcome === 'exhausted');
  await runtime.enterPark(
    {
      ...decision,
      ...(result.finding !== undefined && {
        kind: 'gate_blocked' as const,
        cause: { kind: 'person' as const, code: 'finding_decision' },
        finding: result.finding,
        allowedInputs: ['decide_finding', 'override', 'redo'] as CrProgressPark['allowedInputs'],
      }),
      ...(attribution.activityType !== undefined &&
        attribution.recordIds.length === 0 && {
          beforeDispatch: true,
        }),
      reasonRef,
      sourceRef:
        result.steppedIn === undefined ? null : { kind: 'step_in', id: result.steppedIn.stepInId },
      ...(decision.kind === 'exhausted' && { exhaustedBudget: gate?.exhaustedBudget ?? 'review' }),
    },
    attribution.activityType,
    attribution.recordIds,
  );
}

// Replay only: histories predating the typed outcome keep their recorded park and commands.
function legacyParkDecision(row: WorkflowStepRow, result: StepExecutionResult, exhausted: boolean) {
  const kind =
    row.kind === 'gate_cycle' && isConvergenceAsk(result)
      ? 'gate_blocked'
      : parkKind(row, result, exhausted);
  return {
    kind,
    cause: parkCause(kind, result),
    allowedInputs: resultParkInputs(row, result, kind),
  };
}

function parkKind(
  row: WorkflowStepRow,
  result: StepExecutionResult,
  exhausted: boolean,
): CrProgressPark['kind'] {
  if (result.outputData?.['designCorrectionUnavailable'] === true) return 'error';
  if (result.steppedIn !== undefined) return 'stepped_in';
  if (result.budgetContinuationStop !== undefined)
    return result.budgetContinuationStop.kind === 'ownership' ? 'error' : 'session_cap';
  if (result.baseCheckFailure !== undefined)
    return row.kind === 'gate_cycle' ? 'gate_blocked' : 'error';
  if (exhausted) return 'exhausted';
  if (result.errorMessage?.startsWith('session capped') === true) return 'session_cap';
  if (result.outputData?.['environmentFailure'] === true) return 'environment';
  if (
    row.kind === 'activity' &&
    row.activityType === 'phase_closer' &&
    result.outputData?.['statusesReadable'] !== undefined
  )
    return 'closer';
  if (result.errorMessage?.includes('produced no verdict') === true) return 'no_verdict';
  return row.kind === 'gate_cycle' ? 'gate_blocked' : 'error';
}
function resultParkInputs(
  row: WorkflowStepRow,
  result: StepExecutionResult,
  kind: CrProgressPark['kind'],
): CrProgressPark['allowedInputs'] {
  if (
    result.budgetContinuationStop !== undefined ||
    result.outputData?.['designCorrectionUnavailable'] === true
  )
    return ['redo'];
  if (result.baseCheckFailure !== undefined) return ['resume', 'redo'];
  return parkInputs(kind, row.kind === 'gate_cycle');
}
function parkInputs(kind: CrProgressPark['kind'], gate: boolean): CrProgressPark['allowedInputs'] {
  if (kind === 'exhausted') return ['grant_rounds', 'override', 'redo'];
  if (kind === 'stepped_in') return ['carry_on', 'redo'];
  if (kind === 'closer' || gate) return ['resume', 'override', 'redo'];
  return ['resume', 'redo'];
}
function parkCause(
  kind: CrProgressPark['kind'],
  result: StepExecutionResult,
): CrProgressPark['cause'] {
  if (result.baseCheckFailure !== undefined)
    return {
      kind: result.baseCheckFailure === 'conflict' ? 'validation' : 'infrastructure',
      code: result.baseCheckFailure === 'conflict' ? 'base_conflict' : 'base_unchecked',
    };
  if (result.interrupted !== undefined) return { kind: 'system', code: result.interrupted.cause };
  if (kind === 'stepped_in') return { kind: 'person', code: kind };
  if (kind === 'gate_blocked' && isConvergenceAsk(result))
    return { kind: 'person', code: 'not_converging' };
  return { kind: 'work', code: kind };
}

// The gate's convergence question (verified-review-cycle 8.2): a blocked result carrying it.
function isConvergenceAsk(result: StepExecutionResult): boolean {
  return (
    typeof result.outputData?.['convergence'] === 'object' &&
    result.outputData['convergence'] !== null
  );
}

async function waitPark(deps: RunDeps): Promise<boolean> {
  const { runtime } = deps;
  while (runtime.state.park !== null) {
    await applyControls(deps);
    if (runtime.currentPark() === null) return false;
    const input = runtime.state.inputs.find((input) =>
      runtime.state.park?.allowedInputs.includes(input.kind),
    );
    if (input === undefined) {
      await runtime.condition(() =>
        runtime.state.inputs.some(
          (input) =>
            Boolean(runtime.state.park?.allowedInputs.includes(input.kind)) ||
            ['pause', 'unpause', 'cancel', 'redo', 'step_in'].includes(input.kind),
        ),
      );
      continue;
    }
    const overridden = input.kind === 'override';
    await runtime.releasePark(input);
    if (overridden)
      runtime.change((state) => {
        const step = entryOf(state.steps, runtime.key);
        if (step !== undefined) step.status = 'success';
      });
    await runtime.consumeApplied(input);
    return overridden;
  }
  return false;
}

function humanResolver(runtime: StateRuntime): HumanStepResolver {
  return {
    async awaitVerdict(activityType, ticketId) {
      if (ticketId === undefined) throw new Error('human wait has no durable ticket identity');
      await runtime.enterPark(
        {
          kind: 'verdict_wait',
          cause: { kind: 'person', code: 'verdict' },
          reasonRef: { kind: 'ticket', id: ticketId },
          allowedInputs: ['verdict', 'redo'],
          sourceRef: { kind: 'ticket', id: ticketId },
        },
        activityType,
      );
      runtime.selectActivity(activityType, ticketId);
      if (
        runtime.state.park?.kind === 'verdict_wait' &&
        runtime.state.park.sourceRef?.id !== ticketId
      ) {
        runtime.change((state) => {
          if (state.park !== null)
            state.park.sourceRefs = [
              ...(state.park.sourceRefs ?? []),
              { kind: 'ticket', id: ticketId },
            ];
        });
      }
      for (;;) {
        await runtime.condition(() =>
          runtime.state.inputs.some(
            (input) =>
              (input.kind === 'verdict' && input.activityType === activityType) ||
              (input.kind === 'session_cap' && input.activityType === activityType) ||
              ['redo', 'cancel'].includes(input.kind),
          ),
        );
        if (runtime.pending('redo') !== undefined) throw new RedoRequested();
        if (runtime.pending('cancel') !== undefined)
          throw new wf.CancelledFailure('cancelled by operator');
        const cap = runtime.pending('session_cap');
        if (cap?.kind === 'session_cap' && cap.activityType === activityType) {
          await runtime.consume(cap);
          throw new SessionCapped(
            {
              activityType,
              phaseId: runtime.state.position.phaseId,
              stepKey: runtime.key,
              reason: cap.reason,
            },
            cap.reason,
          );
        }
        const verdict = runtime.state.inputs.find(
          (input) => input.kind === 'verdict' && input.activityType === activityType,
        );
        if (verdict?.kind !== 'verdict') continue;
        const data = await runtime.inputPayload(verdict);
        await runtime.consume(verdict);
        await runtime.retireHumanWait(ticketId);
        return {
          ...mapSavedVerdict(
            { activityType, phaseId: runtime.state.position.phaseId, outcome: verdict.outcome },
            data,
            wf.patched,
          ),
          sourceRef: verdict.source,
        };
      }
    },
    async awaitAnswer(_stepKey, askId) {
      const activityType = await runtime.askingActivity(askId);
      await runtime.enterPark(
        {
          kind: 'ask_wait',
          cause: { kind: 'person', code: 'ask' },
          reasonRef: { kind: 'ask', id: askId },
          allowedInputs: ['ask_answer', 'redo'],
          sourceRef: { kind: 'ask', id: askId },
        },
        activityType,
      );
      runtime.selectActivity(activityType, askId);
      await runtime.condition(() =>
        runtime.state.inputs.some(
          (input) =>
            (input.kind === 'ask_answer' && input.askId === askId) ||
            ['redo', 'cancel'].includes(input.kind),
        ),
      );
      if (runtime.pending('redo') !== undefined) throw new RedoRequested();
      if (runtime.pending('cancel') !== undefined)
        throw new wf.CancelledFailure('cancelled by operator');
      const answer = runtime.state.inputs.find(
        (input) => input.kind === 'ask_answer' && input.askId === askId,
      );
      if (answer === undefined) throw new Error('ask wait woke without its answer');
      runtime.state = clearFor(runtime.state, { kind: 'resume', inputId: answer.id }).state;
      await runtime.consumeApplied(answer);
    },
    clearVerdicts() {
      /* Consumed inputs cannot answer a subsequent round. */
    },
  };
}

// The run records where it is against its stop in the CR store (one-cr-store 7.5): its arrival,
// its leave and a pass with no wait, each one `stopReached`. Before this patch the activity was
// registered and never called, so `stopped_at` was never set; a history from before it replays
// without the calls.
export const RECORD_STOP_POINT_PATCH = 'record-stop-point';

async function recordStop(
  deps: RunDeps,
  at: 'arrived' | 'left' | 'passed',
  stepIndex: number,
): Promise<void> {
  const { runtime, system } = deps;
  const stopAfter = runtime.input.stopAfter;
  if (stopAfter === undefined || !wf.patched(RECORD_STOP_POINT_PATCH)) return;
  await system.recordStopPointFn({
    correlationId: runtime.state.correlationId,
    changeRequestId: runtime.state.crId,
    stopAfter,
    stepIndex,
    epoch: runtime.state.control.stop.epoch,
    at,
    when: new Date().toISOString(),
  });
}

async function stopPoint(deps: RunDeps, row: WorkflowStepRow): Promise<void> {
  const { runtime } = deps;
  const after = runtime.input.stopAfter;
  if (after === undefined || runtime.state.control.stop.passed) return;
  const index = stopIndexOf(runtime.input.definition.steps, after);
  const position = runtime.input.definition.steps.findIndex((step) => step.id === row.id);
  if (index !== null && position < index) return;
  if (index === null) {
    runtime.change((state) => {
      state.control.stop.passed = true;
    });
    await recordStop(deps, 'passed', row.stepIndex);
    return;
  }
  runtime.change((state) => {
    state.control.stop.at = runtime.key;
    state.control.stop.epoch += 1;
  });
  const waitsAt = runtime.input.definition.steps.at(index)?.stepIndex ?? row.stepIndex;
  await recordStop(deps, 'arrived', waitsAt);
  const provenanceRecorded = wf.patched('stop-point-provenance-v1');
  await runtime.enterPark({
    kind: 'stop_point',
    cause: provenanceRecorded
      ? stopParkCause(runtime.input.stopSource, after)
      : { kind: 'person', code: after },
    ...(provenanceRecorded
      ? { stopSource: runtime.input.stopSource ?? { kind: 'unknown' as const } }
      : {}),
    reasonRef: null,
    allowedInputs: ['stop_release', 'redo'],
    sourceRef: null,
  });
  try {
    await waitPark(deps);
  } catch (error) {
    // Redone away from it: the arrival is over. Anything else (a cancel) goes on as it was.
    if (error instanceof RedoRequested) await recordStop(deps, 'left', waitsAt);
    throw error;
  }
  // Released.
  await recordStop(deps, 'left', waitsAt);
}

async function previewLease(deps: RunDeps): Promise<boolean> {
  const { runtime, system } = deps;
  for (;;) {
    const tried = await system.acquirePreviewLeaseFn({
      changeRequestId: runtime.state.crId,
      correlationId: runtime.state.correlationId,
    });
    if (tried.kind !== 'waiting') {
      if (runtime.state.park?.kind === 'preview_wait')
        runtime.change((state) => {
          state.park = null;
        });
      return tried.kind === 'taken';
    }
    const ref = await runtime.save('event', {
      holders: tried.holders,
      max: tried.max,
      since: tried.since,
    });
    await runtime.enterPark({
      kind: 'preview_wait',
      since: tried.since,
      cause: { kind: 'infrastructure', code: 'preview_capacity' },
      reasonRef: ref,
      allowedInputs: ['preview_available', 'redo'],
      sourceRef: null,
    });
    await runtime.condition(() => runtime.state.inputs.length > 0, '30 minutes');
    try {
      await applyControls(deps);
      await paused(deps);
    } catch (error) {
      if (error instanceof RedoRequested)
        await system.leavePreviewWaitFn({
          changeRequestId: runtime.state.crId,
          correlationId: runtime.state.correlationId,
        });
      throw error;
    }
    const available = runtime.pending('preview_available');
    if (available === undefined) {
      runtime.change((state) => {
        state.park = null;
      });
    } else {
      runtime.state = clearFor(runtime.state, { kind: 'resume', inputId: available.id }).state;
      await runtime.consumeApplied(available);
    }
  }
}

async function settleCompletion(deps: RunDeps): Promise<void> {
  for (;;) {
    await deps.runtime.condition(() => wf.allHandlersFinished());
    await runBody(deps);
    if (
      wf.allHandlersFinished() &&
      !deps.runtime.state.control.paused &&
      deps.runtime.state.inputs.every(
        (input) => !['pause', 'unpause', 'redo', 'cancel'].includes(input.kind),
      )
    )
      return;
  }
}

async function terminal(
  deps: RunDeps,
  outcome: 'completed' | 'cancelled' | 'failed',
  reason?: string,
  failure?: TemporalFailureDescription,
): Promise<void> {
  const { runtime, system } = deps;
  const merged = runtime.state.delivery.mergeRecordRef !== null;
  const retiredParkRef =
    runtime.state.park === null ? null : await runtime.save('event', { park: runtime.state.park });
  const ref = await runtime.save('event', {
    outcome,
    ...(reason === undefined ? {} : { reason }),
    // The whole description (failure-logging-and-diagnosis 2.1): bounded, no stack.
    ...(failure !== undefined && { failure }),
  });
  if (outcome === 'completed') await settleCompletion(deps);
  await journalDesignCorrectionProgress(runtime);
  const queued = [...runtime.state.inputs];
  runtime.noteCheckpoint(`terminal.${outcome}`);
  runtime.state = clearFor(runtime.state, {
    kind: 'terminal',
    outcome,
    at: new Date(Date.now()).toISOString(),
    evidenceRefs: [ref],
    retiredParkRef,
  }).state;
  await runtime.checkpoint();
  for (const input of queued) await runtime.consumeApplied(input);
  let data: Record<string, unknown> = {};
  if (outcome === 'completed') data = { phasesCompleted: runtime.state.phases.length };
  else if (reason !== undefined)
    data = { error: reason, ...(failure !== undefined && { failure: failedEventData(failure) }) };
  await system.publishEventFn({
    type: `cr.workflow.${outcome}`,
    changeRequestId: runtime.state.crId,
    correlationId: runtime.state.correlationId,
    eventId: `cr:${runtime.state.crId}:generation:${String(runtime.state.generation)}:seq:${String(runtime.state.seq)}:terminal`,
    data,
  });
  await system.cancelOpenTicketsFn({
    changeRequestId: runtime.state.crId,
    correlationId: runtime.state.correlationId,
    scope: 'all',
    reason: `workflow ${outcome}`,
  });
  // Nothing the base run writes outlives the worktree: it is cancelled and waited for first.
  await deps.base.stop();
  if (outcome === 'completed' && merged && wf.patched(AFTER_MERGE_PATCH)) {
    try {
      await system.afterMergeFn({
        changeRequestId: runtime.state.crId,
        correlationId: runtime.state.correlationId,
      });
    } catch (error) {
      wf.log.warn('after-merge command did not run', {
        ...describeTemporalFailure(error),
        changeRequestId: runtime.state.crId,
        correlationId: runtime.state.correlationId,
      });
    }
  }
  if (removesWorktree(outcome)) {
    try {
      await system.cleanupCrWorktreeFn({
        changeRequestId: runtime.state.crId,
        correlationId: runtime.state.correlationId,
      });
    } catch (error) {
      wf.log.warn('terminal cleanup retained its worktree', {
        ...describeTemporalFailure(error),
        changeRequestId: runtime.state.crId,
        correlationId: runtime.state.correlationId,
      });
    }
  }
}

// The marker for a cancelled CR keeping its worktree and branch (_plans/one-redo-always-available.md,
// 1.5). A history recorded before it removed them on cancel, and replays doing so; a history that
// takes it keeps them, as a failed CR's are kept, so a redo can find them. The leftover reaper
// removes both once the failed grace (`CR_REAPER_FAILED_GRACE_DAYS`) has passed.
export const CANCEL_KEEPS_WORKTREE_PATCH = 'cancel-keeps-worktree';

export const AFTER_MERGE_PATCH = 'after-merge-command';

// Whether the terminal cleanup removes the CR's worktree: a completed CR's always, a failed CR's
// never, a cancelled CR's only on a history from before the marker. `wf.patched` is asked only
// on the cancel path, so a completed or failed history records no marker.
function removesWorktree(outcome: 'completed' | 'cancelled' | 'failed'): boolean {
  if (outcome === 'completed') return true;
  if (outcome === 'failed') return false;
  return !wf.patched(CANCEL_KEEPS_WORKTREE_PATCH);
}

// What `cr.workflow.failed` carries of the failure beside its `error` text (2.1): the step that
// failed and what kind of failure it was, with the bounded chain — never a stack.
function failedEventData(failure: TemporalFailureDescription): Record<string, unknown> {
  return {
    ...(failure.activityType !== undefined && { activityType: failure.activityType }),
    failureKind: failure.failureKind,
    ...(failure.timeoutType !== undefined && { timeoutType: failure.timeoutType }),
    ...(failure.applicationType !== undefined && { type: failure.applicationType }),
    chain: failure.chain,
    ...(failure.chainOmitted !== undefined && { chainOmitted: failure.chainOmitted }),
  };
}
