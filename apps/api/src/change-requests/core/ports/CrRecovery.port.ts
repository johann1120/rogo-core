// Workflow recovery (_plans/change-request-agent-interface.md 4.4): `recover_cr`'s operation, behind
// a port so the agent interface's tool and its approval executor reach the one wired instance.
// The implementation is `core/agent-interface/recovery.ts` (`CoreCrRecovery`).

import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import type { RecordedActor } from '../../../shared/core/domain/actor.js';

// The two causes recovery acts on, as the in-flight view names them.
export type RecoveryCause = 'cannot_replay' | 'not_picked_up';

// What `cannot_replay` does after the run is terminated.
export type RecoveryAction = 'cancel' | 'restart';

// What a recovery does, as the audit line names it. `terminate_and_restart`: `recover_cr`'s restart
// of a run that cannot replay, the one redo from the first step. `redo`: any started change request
// run again from the step a person picked, its open run terminated first (`redoFrom`; Restart is
// this from the first step). The audit schema still knows `restart_failed`, which older lines carry.
export type RecoveryKind =
  | 'terminate_and_cancel'
  | 'terminate_and_restart'
  | 'restart_worker'
  | 'redo';

export type RecoveryRefusal =
  // No change request of that id.
  | 'NOT_FOUND'
  // A draft, or (`redoFrom`) a change request with no state record: no workflow was ever started.
  | 'NOT_STARTED'
  // Already completed, failed or cancelled.
  | 'TERMINAL'
  // `redoFrom` on a completed change request: its work has landed; a new change request redoes it.
  | 'COMPLETED'
  // `redoFrom` naming a step its frozen definition or its state does not have.
  | 'NO_SUCH_STEP'
  // `redoFrom` naming a step a step before it did not finish (finished: success or skipped).
  | 'PREDECESSOR_NOT_FINISHED'
  // `redoFrom` terminated the run, and its running attempt did not end within the change
  // request's heartbeat timeout: the branch cannot be reset under it. Asking again waits again.
  | 'BUSY'
  // The workflow's run is not the one the request named, or it closed by itself.
  | 'STALE'
  // The cause the request was made on does not hold now.
  | 'NO_CAUSE'
  // `cannot_replay` without `action`.
  | 'ACTION_REQUIRED'
  // `restart` on a change request with no recorded definition to run again.
  | 'NO_DEFINITION'
  // A worker restart was requested less than the interval ago.
  | 'RATE_LIMITED'
  // Temporal could not be asked.
  | 'TEMPORAL_UNREACHABLE'
  // `redoFrom` on one whose worktree is gone (the leftover reaper took it after
  // its grace).
  | 'NO_WORKTREE';

export interface RecoveryCheck {
  changeRequestId: string;
  // The cause that holds now; null when neither does (or the CR is not running).
  cause: RecoveryCause | null;
  // The workflow's current run: what a request names as `expectedRunId`.
  runId: string | null;
  // Whether `recover` would act now on `cause`, and if not, why.
  prerequisites: { ok: boolean; reasons: string[] };
}

export interface RecoveryRequest {
  // The cause the request was made on.
  cause: RecoveryCause;
  // `cannot_replay` only: cancel or restart the change request after the terminate.
  action?: RecoveryAction;
  // The run the request was made on (`check().runId`): a run that took its place refuses STALE.
  expectedRunId: string;
  by: RecordedActor;
  // The act's context; its `executionId` makes a repeat find its outcome.
  audit?: ActionAuditContext;
}

// The step a redo runs again from, with what it was asked with.
export interface RedoFrom {
  // The step's key in the change request's state: `cr/<stepId>`, or a phase's step
  // `phase:<id>/<stepId>`.
  stepKey: string;
  instructions: string | null;
  updateBase: boolean;
  // The token of the preview the person read; a preview that changed since throws
  // `RedoPreviewChangedError` before anything is terminated. Null: none was shown.
  previewToken: string | null;
  // Run on today's CR definition instead of the one frozen at the start
  // (`pipeline/redo/current-definition.ts`): only from a CR step whose earlier steps are unchanged.
  currentDefinition?: boolean;
}

// `redoFrom`'s request (_plans/one-redo-always-available.md 1.1).
export interface RedoFromRequest extends RedoFrom {
  // The workflow run the person saw: another run in its place refuses STALE, unless it is the
  // restart of this one (`reused`).
  expectedRunId: string;
  by: RecordedActor;
  // The act's context; its `executionId` makes a repeat find the redo it already filed.
  audit?: ActionAuditContext;
}

export interface RecoveryEffects {
  // This call terminated the run (false when it was already terminated).
  terminated: boolean;
  // The change request is cancelled (now or already).
  cancelled: boolean;
  ticketsCancelled: number;
  // The worktree went. Always null now: a cancel keeps the worktree and branch for the failed grace
  // (_plans/one-redo-always-available.md 1.5) so the change request can be redone; the leftover
  // reaper removes them after it. No recovery removes a worktree.
  worktreeRemoved: boolean | null;
  // The worker restart request this answer stands on.
  workerRestartRequestedAt: string | null;
  // A restart: the run that replaced the terminated one (null when it could not be described),
  // its generation, and the redo request the first step's reset was prepared under.
  restarted: {
    runId: string | null;
    generation: number | null;
    redoRequestNumber: number | null;
  } | null;
}

export type RecoveryOutcome =
  | {
      status: 'done' | 'reused';
      kind: RecoveryKind;
      runId: string;
      says: string;
      effects: RecoveryEffects;
    }
  | {
      status: 'refused';
      code: RecoveryRefusal;
      kind: RecoveryKind | null;
      runId: string | null;
      says: string;
    };

// Whether the mutation of a request already happened, for an approval's recovery of an
// interrupted execution (plan 2.4).
export type RecoveryEffect = 'done' | 'not_done';

export interface CrRecovery {
  check(changeRequestId: string): Promise<RecoveryCheck>;
  recover(changeRequestId: string, request: RecoveryRequest): Promise<RecoveryOutcome>;
  effectOf(
    changeRequestId: string,
    request: Pick<RecoveryRequest, 'cause' | 'action' | 'expectedRunId'> & { executionId: string },
  ): Promise<RecoveryEffect>;
  // The one redo (_plans/one-redo-always-available.md): any started change request — running,
  // parked, unable to replay, failed or cancelled — again from `request.stepKey` in its next
  // generation's run, every step before it kept. An open run is terminated first and its running
  // attempt waited for. Refused only when there is nothing to run (no state record, no frozen
  // definition, no worktree, no such step, completed) or a step before it did not finish.
  redoFrom(changeRequestId: string, request: RedoFromRequest): Promise<RecoveryOutcome>;
}

let _impl: CrRecovery | undefined;

export function registerCrRecovery(impl: CrRecovery): void {
  _impl = impl;
}

export function getCrRecovery(): CrRecovery {
  if (!_impl) {
    throw new Error('CrRecovery not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetCrRecovery(): void {
  _impl = undefined;
}
