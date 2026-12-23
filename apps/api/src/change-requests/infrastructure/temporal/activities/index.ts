import { makePrepareDesignCorrectionFn } from './prepare-design-correction.js';
import { makeRunAskFormatFn, makeRunAskSandboxFn } from './run-ask-sandbox.js';
// The activity functions, built over the ports the worker hands them.
// `Worker.create({ activities: createActivities(ports) })` registers the
// object; the workflow files use `wf.proxyActivities<Activities>` so
// signatures stay typed end-to-end. No activity reaches the port registry —
// its dependencies are exactly what `WorkerPorts` names (see worker-ports.ts),
// which is how the worker/api boundary is enforced by the type checker.

import {
  failModelAnalysisFn,
  runModelAnalysisFn,
} from '../../../../run-insights/infrastructure/temporal/run-analysis/run-model-analysis.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import { runHeadlessIntakeFn } from '../cr-intake/run-headless-intake.js';
import { makeAcquirePreviewLeaseFn } from './acquire-preview-lease.js';
import { makeAfterMergeFn } from './after-merge.js';
import {
  makeBaseVerificationFn,
  makeRecordBaseVerificationUnavailableFn,
} from './base-verification.js';
import { makeCancelOpenTicketsFn } from './cancel-open-tickets.js';
import { makeCaptureAcceptedDesignDeliveriesFn } from './capture-design-deliveries.js';
import { makeCleanupCrWorktreeFn } from './cleanup-cr-worktree.js';
import { makeConvergenceCheckpointsFn } from './convergence-checkpoints.js';
import { makeCrEvidenceFns } from './cr-evidence.js';
import { makeCrInputFns } from './cr-input.js';
import { makeCrProgressFns } from './cr-progress.js';
import { makeDesignCorrectionEvidenceFn } from './design-correction-evidence.js';
import { makeEarlyUpdateFn } from './early-update.js';
import { makeExecuteActivityFn } from './execute-activity.js';
import { runInvariantSweepFn } from './invariant-sweep.js';
import { makeLeavePreviewWaitFn } from './leave-preview-wait.js';
import { makeLoadDesignCorrectionBatchFn } from './load-design-correction.js';
import { makePrepareRedoFn } from './prepare-redo.js';
import { makePublishEventFn } from './publish-event.js';
import { makeRecordStopPointFn } from './record-stop-point.js';
import { makeResolvePanelsFn } from './resolve-panels.js';
import { makeStopFailedPreviewFn } from './stop-failed-preview.js';
import { makeSynthesizePhasesFn } from './synthesize-phases.js';
import { makeTakeTargetFn } from './take-target.js';
import { makeTransitionPhaseStateFn } from './transition-phase-state.js';

export type {
  HeadlessIntakeInput,
  HeadlessIntakeResult,
} from '../cr-intake/run-headless-intake.js';
export type {
  AcquirePreviewLeaseInput,
  AcquirePreviewLeaseResult,
} from './acquire-preview-lease.js';
export type {
  BaseVerificationFnInput,
  BaseVerificationFnResult,
  RecordBaseVerificationUnavailableFnInput,
  RecordBaseVerificationUnavailableFnResult,
} from './base-verification.js';
export type {
  CancelOpenTicketsInput,
  CancelOpenTicketsResult,
} from './cancel-open-tickets.js';
export type {
  CaptureAcceptedDesignDeliveriesFnInput,
  CaptureAcceptedDesignDeliveriesFnResult,
} from './capture-design-deliveries.js';
export type { CleanupCrWorktreeInput } from './cleanup-cr-worktree.js';
export type {
  ConvergenceCheckpointsFnInput,
  ConvergenceCheckpointsFnResult,
} from './convergence-checkpoints.js';
export type {
  ApplyCrChangesInput,
  CrProgressSliceResult,
  ReadCrProgressInput,
} from './cr-progress.js';
export type {
  DesignCorrectionEvidenceFnInput,
  DesignCorrectionEvidenceFnResult,
} from './design-correction-evidence.js';
export type { EarlyUpdateFnInput } from './early-update.js';
export type { ExecuteActivityFnInput, ExecuteActivityFnResult } from './execute-activity.js';
export type { RunInvariantSweepInput, RunInvariantSweepResult } from './invariant-sweep.js';
export type { LeavePreviewWaitInput, LeavePreviewWaitResult } from './leave-preview-wait.js';
export type { PrepareDesignCorrectionFnInput } from './prepare-design-correction.js';
export type { PrepareRedoFnInput } from './prepare-redo.js';
export type { PublishEventInput } from './publish-event.js';
export type { RecordStopPointInput } from './record-stop-point.js';
export type { ResolvePanelsFnInput, ResolvePanelsFnResult } from './resolve-panels.js';
export type {
  StopFailedPreviewInput,
  StopFailedPreviewResult,
} from './stop-failed-preview.js';
export type { SynthesizePhasesInput } from './synthesize-phases.js';
export type { TakeTargetFnInput } from './take-target.js';
export type {
  TransitionPhaseStateInput,
  TransitionPhaseStateResult,
} from './transition-phase-state.js';

export function createActivities(ports: WorkerPorts) {
  return {
    runAskSandboxFn: makeRunAskSandboxFn(ports),
    runAskFormatFn: makeRunAskFormatFn(ports),
    // The workflow's progress through the CR store (one-cr-store 8.3): the run's first read and
    // every transition.
    ...makeCrProgressFns(ports),
    ...makeCrEvidenceFns(ports),
    ...makeCrInputFns(ports),
    // One try at a preview lease before `preview_deploy` (rogo-preview-cap-and-build 2.1).
    acquirePreviewLeaseFn: makeAcquirePreviewLeaseFn(ports),
    cancelOpenTicketsFn: makeCancelOpenTicketsFn(ports),
    captureAcceptedDesignDeliveriesFn: makeCaptureAcceptedDesignDeliveriesFn(ports),
    cleanupCrWorktreeFn: makeCleanupCrWorktreeFn(ports),
    // The two checkpoints' text a gate that does not converge asks the person with
    // (verified-review-cycle 8.2). Read-only.
    convergenceCheckpointsFn: makeConvergenceCheckpointsFn(ports),
    executeActivityFn: makeExecuteActivityFn(ports),
    earlyUpdateFn: makeEarlyUpdateFn(ports),
    // Before a doer ahead of the build: the latest target branch taken in (take-target).
    takeTargetFn: makeTakeTargetFn(ports),
    // The repository's checks on the base while the design steps run (early-lint 3.3), and the
    // record of that run's own failure.
    baseVerificationFn: makeBaseVerificationFn(ports),
    recordBaseVerificationUnavailableFn: makeRecordBaseVerificationUnavailableFn(ports),
    // A redo rewound the CR out of its preview-lease wait: its waiting row goes (2.2).
    leavePreviewWaitFn: makeLeavePreviewWaitFn(ports),
    prepareRedoFn: makePrepareRedoFn(ports),
    prepareDesignCorrectionFn: makePrepareDesignCorrectionFn(ports),
    loadDesignCorrectionBatchFn: makeLoadDesignCorrectionBatchFn(ports),
    // A design correction's evidence off the round's reviewer records, on a history that hands
    // upstream by id (plan-review-on-the-shared-doer-reviewer-base 3.3). Read-only.
    designCorrectionEvidenceFn: makeDesignCorrectionEvidenceFn(ports),
    publishEventFn: makePublishEventFn(ports),
    // The run arrived at, left or passed its stop point (_plans/mvp-rework/10-cr-orchestration.md).
    recordStopPointFn: makeRecordStopPointFn(ports),
    // Which steps a panel runs, at the caller's level (review-panels 4.1). Read-only.
    resolvePanelsFn: makeResolvePanelsFn(ports),
    synthesizePhasesFn: makeSynthesizePhasesFn(ports),
    // A failed `preview_deploy`'s `stop`, and its lease back only on success (2.5).
    stopFailedPreviewFn: makeStopFailedPreviewFn(ports),
    afterMergeFn: makeAfterMergeFn(ports),
    transitionPhaseStateFn: makeTransitionPhaseStateFn(ports),
    // Reads nothing but the invariant sweep (features/invariants), which
    // resolves its own ports — no worker port to hand it.
    runInvariantSweepFn,
    // Change request intake's headless run (stage 2, chunk 4e), over intake's
    // own ports, which the worker registers as the api does.
    runHeadlessIntakeFn,
    // A model analysis of runs (_plans/cr-retro/run-analysis-service.md, 6.5), over the
    // analyst the shared wiring registers.
    runModelAnalysisFn,
    failModelAnalysisFn,
  };
}

// What the workflow proxies are typed against.
export type Activities = ReturnType<typeof createActivities>;
