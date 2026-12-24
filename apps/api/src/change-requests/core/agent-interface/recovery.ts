import { clearRedoSessions } from '../pipeline/redo/clear-sessions.js';
import { getCrStore } from '../ports/CrStore.port.js';
import { clearedStepPrefixes, clearRedoRounds } from '../state/clearing-scope.js';
// `recover_cr`'s operation (_plans/change-request-agent-interface.md 4.4): real workflow recovery
// for the two causes nothing on the CR page clears.
//
//   cannot_replay — the run's workflow task fails on every replay, so every signal lands in its
//     history and never runs. The run is TERMINATED (the one way out: a cancel is a signal too),
//     then the change request is cancelled the way the workflow's own cancel would have: the row
//     `cancelled` through the state service with its `cr.state.changed`, the pending tickets
//     cancelled, `cr.workflow.cancelled` published (the run record seals on it, the terminal
//     parity invariant reads it). Its worktree and branch are KEPT for the failed grace
//     (`CR_REAPER_FAILED_GRACE_DAYS`, _plans/one-redo-always-available.md 1.5), so the cancelled
//     change request can be redone; the leftover reaper takes them after it. Its developers'
//     worktrees, its preview and its labelled Docker objects are the leftover reaper's too, which
//     runs in the worker (the process with the Docker socket) and takes every ended CR.
//
//     `restart` is the one redo below (`redo`) from the first step, once the cause is re-checked:
//     its own terminate of the named run, its wait for the running attempt, then the change
//     request again from its first step in a NEW run under the same workflow id (`cr-<id>`, the
//     only id a CR has). Its answer and audit keep the kind `terminate_and_restart`. The
//     old run's pending tickets are cancelled, a redo request for the first step is filed and
//     prepared (`prepareRedo`: the branch started over on the target branch's head, its intake
//     carried onto it, the phases superseded), and
//     the new run starts on the definition and settings the CR froze at its start. The new run is
//     the next GENERATION (`domain/workflow-generation.ts`): its event ids are `cr-<id>~g<n>:<seq>`
//     and its activity record ids hash `cr-<id>~g<n>/<activityId>`, so neither repeats the old
//     run's (`event_log.event_id` is unique; records are upserted by id). The new run writes the
//     row's status itself, with its `cr.state.changed`, from its first step on. Its start's memo
//     names the run it replaced (`restartOf`): a repeat that finds such a run answers `reused`.
//
//   redo — the one redo (_plans/one-redo-always-available.md): any started change request —
//     running, parked, unable to replay, failed or cancelled — again from the step a person picked
//     (a CR step, or a step of one of its phases), in its next generation's run, every step before
//     it kept (`redoFrom`). Restart is this from the first step (the CR page's, `restart_cr`). Its
//     refusals before it acts are `redoRefusalOf`'s (`pipeline/redo/refusal.ts`), the decision the
//     preview and every tool's call-time check share. An open run is
//     terminated first (its own terminate: no cause is needed), and its running attempt is waited
//     for — a terminate reaches a running activity only at its next heartbeat, and the redo resets
//     the branch — for at most the change request's heartbeat timeout, else BUSY. Refused only
//     when nothing can run (no state record, no frozen definition, no worktree, no such step,
//     completed) or a step before it did not finish. A repeat — the execution's redo already
//     filed, or the run it named already replaced by its restart — answers `reused`. A redo
//     interrupted between its state reservation and its run's start is finished by the next call.
//
//   not_picked_up — a step was scheduled and no worker started it. The worker is restarted: the
//     api records a request (`WorkerRestart.port.ts`), the worker sees it and exits cleanly, and its
//     compose restart policy brings it back. At most one request per `workerRestartEveryMs`.
//
// Every recovery re-checks, live, what the request was made on: the change request is running,
// the workflow's current run is the one the request named (`expectedRunId`, else STALE), and the
// cause still holds — decided by the in-flight view's own rules (`cannotReplay`, `notPickedUp`) on
// fresh facts and a fresh `health()`, never the memo. A repeat under the same execution id finds
// its outcome instead of acting twice: the run already terminated (the cancel is then finished,
// every step of it idempotent), or the worker restart request already carrying that id.
//
// Every answer — done, reused, refused — is one `cr.recovery_requested` audit line.

import { randomUUID } from 'node:crypto';
import { setTimeout as realSleep } from 'node:timers/promises';

import { type CrProgressState, isTerminalCrStatus } from '@rogo/api-schemas';

import { getInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { crLogger, getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { agentField } from '../../../platform/core/audit/action.js';
import { personText } from '../../../platform/core/audit/text.js';
import { frozenValue } from '../../../platform/core/domain/settings/frozen.js';
import { AGENT_STEP_HEARTBEAT_TIMEOUT_MS } from '../../../platform/core/domain/settings/workflow.js';
import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import { getFrozenSettings } from '../../../platform/core/ports/FrozenSettings.port.js';
import { withRunContext } from '../../../run-context.js';
import type { ActionOutcome } from '../../../shared/core/domain/action-audit.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { WorkflowAlreadyStartedError } from '../../../shared/core/domain/errors.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { getEventPublisher } from '../../../shared/core/ports/EventPublisher.port.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { getWorkerRestart } from '../../../shared/core/ports/WorkerRestart.port.js';
import {
  getWorkflowEngine,
  type WorkflowHealth,
  type WorkflowRun,
  WorkflowRunClosedError,
} from '../../../shared/core/ports/WorkflowEngine.port.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import type { RecordedDefinition } from '../domain/definition-snapshot.js';
import { stopOf } from '../domain/stop-point.js';
import { workflowIdFor } from '../domain/workflow-id.js';
import { cancelledCrState, finishCrCancellation } from '../pipeline/cancel-stopped-cr.js';
import { freezeSettings } from '../pipeline/freeze-settings.js';
import { currentStep } from '../pipeline/in-flight/current-step.js';
import type { ChangeRequestFacts, PipelineFactsReader } from '../pipeline/in-flight/facts.js';
import { cannotReplay } from '../pipeline/in-flight/rules/cannot-replay.js';
import { notPickedUp } from '../pipeline/in-flight/rules/not-picked-up.js';
import type { RuleFacts, RuleThresholds } from '../pipeline/in-flight/rules/rule.js';
import { CrProjectionUnavailableError, loadCrStateView } from '../pipeline/read-cr-state-view.js';
import { closeEarlierRuns } from '../pipeline/redo/close-earlier-runs.js';
import { currentDefinitionFor } from '../pipeline/redo/current-definition.js';
import { RedoPreviewChangedError } from '../pipeline/redo/errors.js';
import { prepareRedo } from '../pipeline/redo/prepare-redo.js';
import { readRedoPreview } from '../pipeline/redo/preview.js';
import {
  COMPLETED_WORDS,
  isRedoRefusal,
  type RedoRefusal,
  redoRefusalOf,
} from '../pipeline/redo/refusal.js';
import { fileRedoRequest } from '../pipeline/redo/requests.js';
import { type RedoTarget, startsOver, stateStepKey } from '../pipeline/redo/target.js';
import { getActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../ports/CrChangeNotifier.port.js';
import type {
  CrRecovery,
  RecoveryCause,
  RecoveryCheck,
  RecoveryEffect,
  RecoveryEffects,
  RecoveryKind,
  RecoveryOutcome,
  RecoveryRefusal,
  RecoveryRequest,
  RedoFromRequest,
} from '../ports/CrRecovery.port.js';
import { getCrStateProjection } from '../ports/CrStateProjection.port.js';
import { getCrStateReader } from '../ports/CrStateReader.port.js';
import { getPhaseService, type RedoPhaseEffects } from '../ports/PhaseService.port.js';
import { getRecordPlacement } from '../ports/RecordPlacement.port.js';
import { getRedoRequests } from '../ports/RedoRequests.port.js';
import { getRunHistory } from '../ports/RunHistory.port.js';
import { getScopeContextResolver } from '../ports/ScopeContextResolver.port.js';
import { assertCrState, clearFor, pipelineOf, statusOf } from '../state/index.js';

// The default spacing of worker restart requests: one restart, then time for the worker to boot
// (its healthcheck allows 90 s) and for a step to count as not picked up again (2 min by default).
export const WORKER_RESTART_EVERY_MS = 10 * 60_000;

export interface CrRecoveryDeps {
  facts: Pick<PipelineFactsReader, 'byIds'>;
  // Display names by activity type, for the current step the rules read.
  activityNames: () => Promise<ReadonlyMap<string, string>>;
  // The in-flight view's thresholds: `notPickedUpAfterMs` is the one recovery reads.
  thresholds: RuleThresholds;
  now: () => Date;
  // At most one worker restart request per this long.
  workerRestartEveryMs?: number;
  // `redoFrom`'s wait for a terminated run's running attempt: how it sleeps between looks, and how
  // often it looks. Injected so a spec does not wait.
  sleep?: (ms: number) => Promise<void>;
  attemptPollMs?: number;
}

// How often `redoFrom` looks whether the terminated run's attempt has ended.
const ATTEMPT_POLL_MS = 1000;

// The step a restart runs again from, with what it was asked with: its state key (`cr/<stepId>` or
// `phase:<id>/<stepId>`) and its redo target.
interface RestartFrom {
  key: string;
  target: RedoTarget;
  instructions: string | null;
  updateBase: boolean;
  previewToken: string | null;
  // Today's definition the next run starts on (`currentDefinition`), or null: the frozen one.
  adopt: RecordedDefinition | null;
}

// How the one redo runs for its caller: the kind its answer and refusals name, and the reason the
// terminated run's history records (default: the redo's own).
interface RedoHow {
  kind: RestartedAnswer['kind'];
  reason?: string;
}

// The one redo as `redoFrom` asks it.
const REDO: RedoHow = { kind: 'redo' };

const NO_EFFECTS: RecoveryEffects = {
  terminated: false,
  cancelled: false,
  ticketsCancelled: 0,
  worktreeRemoved: null,
  workerRestartRequestedAt: null,
  restarted: null,
};

// What `cannot_replay` was refused or ran with, before the run is looked at.
type Live =
  | { ok: true; cr: ChangeRequest; run: WorkflowRun }
  | { ok: false; outcome: RecoveryOutcome };

export class CoreCrRecovery implements CrRecovery {
  constructor(private readonly deps: CrRecoveryDeps) {}

  async check(changeRequestId: string): Promise<RecoveryCheck> {
    const none = (reason: string, runId: string | null = null): RecoveryCheck => ({
      changeRequestId,
      cause: null,
      runId,
      prerequisites: { ok: false, reasons: [reason] },
    });
    const cr = await getChangeRequestService().findById(changeRequestId);
    if (!cr) return none('No change request of that id.');
    const status = await checkpointStatusOf(cr.id);
    if (status === 'draft') return none('A draft: no workflow was ever started.');
    if (isTerminalCrStatus(status)) return none(`It is ${status}: nothing runs any more.`);
    let health: WorkflowHealth;
    try {
      health = await getWorkflowEngine().health(workflowIdFor(cr.id));
    } catch (error) {
      crLogger(cr.id, { op: 'recover_cr.check' }).warn(
        { err: error },
        'recovery.temporal_health_failed',
      );
      return none('Temporal could not be asked.');
    }
    const cause = await this.causeNow(cr.id, health);
    if (cause === null) {
      return none('Neither cannot_replay nor not_picked_up holds now.', health.runId);
    }
    if (health.runId === null) return none('The workflow run could not be described.');
    return {
      changeRequestId,
      cause,
      runId: health.runId,
      prerequisites: { ok: true, reasons: [] },
    };
  }

  // In the change request's frame (run-logging 8.6), as `redoFrom`.
  recover(changeRequestId: string, request: RecoveryRequest): Promise<RecoveryOutcome> {
    return withRunContext({ changeRequestId }, () => this.recoverIn(changeRequestId, request));
  }

  private async recoverIn(
    changeRequestId: string,
    request: RecoveryRequest,
  ): Promise<RecoveryOutcome> {
    const outcome =
      request.cause === 'not_picked_up'
        ? await this.restartWorker(changeRequestId, request)
        : await this.terminateRun(changeRequestId, request);
    this.audit(changeRequestId, request, outcome);
    return outcome;
  }

  async effectOf(
    changeRequestId: string,
    request: Pick<RecoveryRequest, 'cause' | 'action' | 'expectedRunId'> & { executionId: string },
  ): Promise<RecoveryEffect> {
    if (request.cause === 'not_picked_up') {
      const latest = await getWorkerRestart().latest();
      return latest?.executionId === request.executionId ? 'done' : 'not_done';
    }
    const cr = await getChangeRequestService().findById(changeRequestId);
    const run = await getWorkflowEngine().describeRun(workflowIdFor(changeRequestId));
    if (request.action === 'restart') {
      return run?.restartOf === request.expectedRunId ? 'done' : 'not_done';
    }
    const status = cr === null ? null : await checkpointStatusOf(cr.id);
    const terminated = run?.runId === request.expectedRunId && run.status === 'terminated';
    // Terminated and not yet cancelled is not done: running it again finishes the cancel.
    return terminated && status === 'cancelled' ? 'done' : 'not_done';
  }

  // ── redo ───────────────────────────────────────────────────────────────────

  redoFrom(changeRequestId: string, request: RedoFromRequest): Promise<RecoveryOutcome> {
    return withRunContext({ changeRequestId }, () => this.redoFromIn(changeRequestId, request));
  }

  private async redoFromIn(
    changeRequestId: string,
    request: RedoFromRequest,
  ): Promise<RecoveryOutcome> {
    const { outcome, target } = await this.redo(changeRequestId, request);
    emitAudit({
      type: 'cr.recovery_requested',
      subject: { changeRequestId },
      payload: {
        kind: 'redo',
        cause: 'redo',
        runId: request.expectedRunId,
        by: actorId(request.by),
        result: outcome.status,
        refusal: outcome.status === 'refused' ? outcome.code : null,
        ...agentField(request.audit, outcome.status),
      },
    });
    // What the person asked for, on the record, as the signal redo writes it (`redoFromStep`): once,
    // when the redo is made — a repeat's line is the first one.
    const redoNumber =
      outcome.status === 'done' ? outcome.effects.restarted?.redoRequestNumber : undefined;
    if (target !== null && redoNumber !== undefined && redoNumber !== null) {
      const instructions = request.instructions?.trim() ?? '';
      emitAudit({
        type: 'cr.redo_requested',
        subject: { changeRequestId, ...(target.phaseId !== null && { phaseId: target.phaseId }) },
        payload: {
          redoNumber,
          stepIndex: target.stepIndex,
          stepKey: target.stepKey,
          label: target.label,
          updateBase: request.updateBase,
          by: actorId(request.by),
          ...(instructions !== '' && { instructions: personText(instructions) }),
          instructionsChars: instructions.length,
          ...agentField(request.audit, outcome.status),
        },
      });
    }
    return outcome;
  }

  // `redoFrom`'s answer, and the step it redid from when it did. `how`: the kind its answer names
  // (`redo`; `terminate_and_restart` for `recover_cr`'s restart) and the reason the terminated
  // run's history records.
  private async redo(
    changeRequestId: string,
    request: RedoFromRequest,
    how: RedoHow = REDO,
  ): Promise<{ outcome: RecoveryOutcome; target: RedoTarget | null }> {
    const { kind } = how;
    const found = await this.redoTarget(changeRequestId, request, kind);
    if ('outcome' in found) return { outcome: found.outcome, target: null };
    const { cr, run, definition: frozen, target } = found;
    // Today's definition, when asked for: decided before anything is terminated, recorded just
    // before the next run's seed (`finishRestart`).
    const current = await currentDefinitionAsked(cr, frozen, request);
    if (current !== null && isRedoRefusal(current)) {
      return { outcome: refused(kind, current.code, run.runId, current.says), target: null };
    }
    // The preview the person read, before anything is terminated: the terminate and the tickets
    // the restart cancels change what it reads, so the request is filed against a fresh read.
    if (request.previewToken !== null) {
      const preview = await readRedoPreview(cr.id, frozen, target);
      if (preview.previewToken !== request.previewToken) throw new RedoPreviewChangedError(preview);
    }
    const timeoutMs = frozenValue(
      await getFrozenSettings().read(cr.id),
      AGENT_STEP_HEARTBEAT_TIMEOUT_MS,
    );
    // Temporal's view of the running attempt, read before the terminate erases it.
    const attempt: AttemptView =
      run.status === 'running' ? await this.attemptBeforeTerminate(cr.id, timeoutMs) : 'unknown';
    let terminatedNow = false;
    if (run.status === 'running') {
      const ended = await this.terminateForRedo(cr, request, how);
      if (ended !== 'terminated' && ended !== 'already') return { outcome: ended, target: null };
      terminatedNow = ended === 'terminated';
    }
    const open = run.status === 'running' || run.status === 'terminated';
    if (open && attempt !== 'none' && !(await this.attemptEnded(cr.id, timeoutMs, attempt))) {
      const says = `Run ${run.runId} is terminated, but its running step has not stopped within its heartbeat timeout; the branch was not reset. Ask again once it has.`;
      return { outcome: refused(kind, 'BUSY', run.runId, says), target: null };
    }
    const instructions = request.instructions?.trim() ?? '';
    const outcome = await this.finishRestart(
      cr,
      run,
      frozen,
      request,
      terminatedNow,
      {
        key: request.stepKey,
        target,
        instructions: instructions === '' ? null : instructions,
        updateBase: request.updateBase,
        // Checked above, before the terminate.
        previewToken: null,
        adopt: current,
      },
      kind,
    );
    return { outcome, target };
  }

  // What a redo runs on — the change request, the run it named, its frozen definition, the step
  // and its target — or its answer before anything is done: a repeat's `reused`, or the refusal.
  private async redoTarget(
    changeRequestId: string,
    request: RedoFromRequest,
    kind: RestartedAnswer['kind'] = 'redo',
  ): Promise<
    | { outcome: RecoveryOutcome }
    | {
        cr: ChangeRequest;
        run: WorkflowRun;
        definition: RecordedDefinition;
        target: RedoTarget;
      }
  > {
    const no = (code: RecoveryRefusal, says: string, runId: string | null = null) => ({
      outcome: refused(kind, code, runId, says),
    });
    const executionId = request.audit?.executionId ?? null;
    const filed =
      executionId === null ? null : await getRedoRequests().findByExecutionId(executionId);
    if (filed !== null && filed.changeRequestId !== changeRequestId) {
      return no(
        'STALE',
        `The execution filed a redo of change request ${filed.changeRequestId}, not of this one; nothing was done.`,
      );
    }
    const cr = await getChangeRequestService().findById(changeRequestId);
    if (!cr) return no('NOT_FOUND', 'No change request of that id.');
    let run: WorkflowRun | null;
    try {
      run = await getWorkflowEngine().describeRun(workflowIdFor(cr.id));
    } catch (error) {
      crLogger(cr.id, { op: 'redo_from' }).warn(
        { err: error },
        'recovery.temporal_describe_failed',
      );
      return no('TEMPORAL_UNREACHABLE', UNREACHABLE);
    }
    if (run === null) return no('STALE', 'Temporal has no workflow for it.');
    // A repeat: the execution's redo already filed and its run replaced, or the run the request
    // named already replaced by its restart. That restart is this request's outcome.
    const replaced = run.runId !== request.expectedRunId;
    if ((filed !== null && replaced) || run.restartOf === request.expectedRunId) {
      return {
        outcome: restarted(cr, request.expectedRunId, run, NO_EFFECTS, 'reused', {
          redoNumber: filed?.number ?? null,
          kind,
          fromWords: filed?.label ?? 'its step',
        }),
      };
    }
    if (replaced) return no('STALE', staleWords(request.expectedRunId, run.runId), run.runId);
    const projection = await getCrStateReader().read(cr.id);
    if (projection === null) {
      return no(
        'NOT_STARTED',
        'It has no state record: no workflow ever ran it. Nothing was done.',
        run.runId,
      );
    }
    const definition = await getChangeRequestService().readDefinition(cr.id);
    const ready = await redoRefusalOf(cr, projection.state, definition, request.stepKey);
    if (isRedoRefusal(ready)) return no(ready.code, ready.says, run.runId);
    if (definition === null) throw new Error('redoRefusalOf passed a redo with no definition');
    return { cr, run, definition, target: ready.target };
  }

  // The open run the redo names, terminated: `terminated` now, `already` (it closed between the
  // describe and ours), or the refusal. No cause is needed: a redo replaces any run.
  private async terminateForRedo(
    cr: ChangeRequest,
    request: RedoFromRequest,
    how: RedoHow,
  ): Promise<'terminated' | 'already' | RecoveryOutcome> {
    const { kind } = how;
    const workflowId = workflowIdFor(cr.id);
    const execution = request.audit?.executionId;
    const under = execution === null || execution === undefined ? '' : ` (execution ${execution})`;
    try {
      const reason =
        how.reason ?? `redo from ${request.stepKey}, by ${actorId(request.by)}${under}`;
      await getWorkflowEngine().terminate(workflowId, reason, request.expectedRunId);
      getLogger().info(
        { workflowId, runId: request.expectedRunId, reason, kind },
        'recover_cr.terminated',
      );
      return 'terminated';
    } catch (error) {
      if (!(error instanceof WorkflowRunClosedError)) throw error;
      const now = await getWorkflowEngine().describeRun(workflowId);
      if (now?.runId === request.expectedRunId) {
        // Closed by itself or by another terminate: redone from its checkpoint, unless that
        // checkpoint is now completed.
        const projection = await getCrStateReader().read(cr.id);
        if (projection !== null && statusOf(projection.state) === 'completed') {
          return refused(kind, 'COMPLETED', now.runId, COMPLETED_WORDS);
        }
        return 'already';
      }
      if (now?.restartOf === request.expectedRunId) {
        return restarted(cr, request.expectedRunId, now, NO_EFFECTS, 'reused', {
          redoNumber: null,
          kind,
          fromWords: 'its step',
        });
      }
      return refused(kind, 'STALE', now?.runId ?? null, 'The run closed before it was terminated.');
    }
  }

  // Whether Temporal sees a live attempt of the run about to be terminated: `live` when it has a
  // started pending activity whose last heartbeat (or, never heartbeated, its schedule) is within
  // the heartbeat timeout; `none` when it has no started one, or that one is past the timeout —
  // a worker that died (a deploy) leaves its record `in_progress`, and nothing will ever end it;
  // `unknown` when Temporal could not be asked.
  private async attemptBeforeTerminate(
    changeRequestId: string,
    timeoutMs: number,
  ): Promise<AttemptView> {
    const health = await this.healthOf(changeRequestId);
    if (health === null) return 'unknown';
    const pending = health.pending;
    if (pending?.state !== 'started') return 'none';
    const sign = Date.parse(pending.lastHeartbeatAt ?? pending.scheduledAt);
    if (Number.isNaN(sign)) return 'unknown';
    return this.deps.now().getTime() - sign > timeoutMs ? 'none' : 'live';
  }

  // Whether the running attempt of the change request's current generation ended — no activity
  // record its state owns is `in_progress` — within its frozen heartbeat timeout. A terminate
  // reaches a running activity at its next heartbeat; it then fails its record (cancelled), so
  // the record leaves `in_progress`. Without Temporal's view (`unknown`: the run was terminated
  // before, the retry after a BUSY, or Temporal could not be asked) a record whose last sign of
  // life is older than the heartbeat timeout counts as dead and is not waited for.
  private async attemptEnded(
    changeRequestId: string,
    timeoutMs: number,
    attempt: Exclude<AttemptView, 'none'>,
  ): Promise<boolean> {
    const sleep = this.deps.sleep ?? realSleep;
    const pollMs = this.deps.attemptPollMs ?? ATTEMPT_POLL_MS;
    const deadline = this.deps.now().getTime() + timeoutMs;
    const look = async (): Promise<boolean> => {
      const aliveSince = attempt === 'live' ? null : this.deps.now().getTime() - timeoutMs;
      if (!(await attemptRunning(changeRequestId, aliveSince))) return true;
      const left = deadline - this.deps.now().getTime();
      if (left <= 0) return false;
      await sleep(Math.min(pollMs, left));
      return look();
    };
    return look();
  }

  // ── not_picked_up ──────────────────────────────────────────────────────────

  private async restartWorker(
    changeRequestId: string,
    request: RecoveryRequest,
  ): Promise<RecoveryOutcome> {
    const kind: RecoveryKind = 'restart_worker';
    const executionId = request.audit?.executionId ?? null;
    const restarts = getWorkerRestart();
    // A repeat of an execution whose request is recorded: that request, not another restart. Asked
    // before the live checks, which a restart that worked has already changed.
    if (executionId !== null) {
      const latest = await restarts.latest();
      if (latest?.executionId === executionId) {
        return {
          status: 'reused',
          kind,
          runId: request.expectedRunId,
          says: `The worker restart was already requested at ${latest.requestedAt} under this execution; nothing was asked again.`,
          effects: { ...NO_EFFECTS, workerRestartRequestedAt: latest.requestedAt },
        };
      }
    }
    const live = await this.liveRun(changeRequestId, request, kind);
    if (!live.ok) return live.outcome;
    if (live.run.status !== 'running') {
      return refused(
        kind,
        'STALE',
        live.run.runId,
        `Its run ${live.run.runId} is ${live.run.status}.`,
      );
    }
    const health = await this.healthOf(live.cr.id);
    if (health === null) return refused(kind, 'TEMPORAL_UNREACHABLE', live.run.runId, UNREACHABLE);
    if ((await this.causeNow(live.cr.id, health)) !== 'not_picked_up') {
      return refused(
        kind,
        'NO_CAUSE',
        live.run.runId,
        'No step waits for a worker past the threshold now; nothing was done.',
      );
    }
    const ask = await restarts.request({
      by: actorId(request.by),
      reason: request.audit?.reason ?? `not_picked_up on ${changeRequestId}`,
      executionId,
      now: this.deps.now(),
      minIntervalMs: this.deps.workerRestartEveryMs ?? WORKER_RESTART_EVERY_MS,
    });
    switch (ask.status) {
      case 'requested': {
        return {
          status: 'done',
          kind,
          runId: live.run.runId,
          says: 'The worker was asked to restart; it exits cleanly and its restart policy brings it back.',
          effects: { ...NO_EFFECTS, workerRestartRequestedAt: ask.request.requestedAt },
        };
      }
      case 'reused': {
        return {
          status: 'reused',
          kind,
          runId: live.run.runId,
          says: `The worker restart was already requested at ${ask.request.requestedAt} under this execution.`,
          effects: { ...NO_EFFECTS, workerRestartRequestedAt: ask.request.requestedAt },
        };
      }
      case 'rate_limited': {
        return refused(
          kind,
          'RATE_LIMITED',
          live.run.runId,
          `The worker was asked to restart at ${ask.last.requestedAt}; the next request is allowed from ${ask.nextAt}.`,
        );
      }
    }
  }

  // ── cannot_replay ──────────────────────────────────────────────────────────

  private async terminateRun(
    changeRequestId: string,
    request: RecoveryRequest,
  ): Promise<RecoveryOutcome> {
    if (request.action === undefined) {
      return refused(
        null,
        'ACTION_REQUIRED',
        request.expectedRunId,
        'cannot_replay needs an action: cancel or restart the change request after the terminate.',
      );
    }
    const restart = request.action === 'restart';
    const kind: RecoveryKind = restart ? 'terminate_and_restart' : 'terminate_and_cancel';
    const live = await this.liveRun(changeRequestId, request, kind);
    if (!live.ok) return live.outcome;
    const { cr, run } = live;
    // A restart runs the definition the CR froze; without one there is nothing to run again, and
    // that is known before anything is terminated.
    const definition = restart ? await getChangeRequestService().readDefinition(cr.id) : null;
    if (restart && definition === null) {
      return refused(
        kind,
        'NO_DEFINITION',
        run.runId,
        'It has no recorded definition to run again; nothing was done.',
      );
    }
    if (definition !== null) return this.restartFromFirst(cr, run, definition, request);
    const finish = (terminatedNow: boolean): Promise<RecoveryOutcome> =>
      this.finishCancel(cr, run.runId, request, terminatedNow);

    if (run.status === 'terminated') return finish(false);
    const ended = await this.terminateNamed(cr, run, request, kind);
    if (ended === 'terminated') return finish(true);
    if (ended === 'already') return finish(false);
    return ended;
  }

  // `cannot_replay`'s restart: the one redo (`redoFrom`) from the first step, on the named run —
  // its own terminate and its wait for the running attempt — once the cause is re-checked live
  // (a run already terminated by an interrupted restart is not). Its answer's kind stays
  // `terminate_and_restart`, its terminate's reason `recover_cr`'s.
  private async restartFromFirst(
    cr: ChangeRequest,
    run: WorkflowRun,
    definition: RecordedDefinition,
    request: RecoveryRequest,
  ): Promise<RecoveryOutcome> {
    const kind = 'terminate_and_restart' as const;
    if (run.status !== 'terminated') {
      const refusal = await this.replayRefusal(cr, run, request, kind);
      if (refusal !== null) return refusal;
    }
    const stepKey = firstStepKeyOf(definition);
    if (stepKey === null) {
      return refused(kind, 'NO_SUCH_STEP', run.runId, 'Its definition names no first step.');
    }
    const { outcome } = await this.redo(
      cr.id,
      {
        stepKey,
        expectedRunId: request.expectedRunId,
        instructions: null,
        updateBase: false,
        previewToken: null,
        by: request.by,
        ...(request.audit !== undefined && { audit: request.audit }),
      },
      { kind, reason: terminateReason(request) },
    );
    return outcome;
  }

  // The named run, re-checked live and terminated: `terminated` now, `already` (closed by a
  // terminate between the describe and ours), or the refusal.
  private async terminateNamed(
    cr: ChangeRequest,
    run: WorkflowRun,
    request: RecoveryRequest,
    kind: RecoveryKind,
  ): Promise<'terminated' | 'already' | RecoveryOutcome> {
    const refusal = await this.replayRefusal(cr, run, request, kind);
    if (refusal !== null) return refusal;
    const workflowId = workflowIdFor(cr.id);
    try {
      const reason = terminateReason(request);
      await getWorkflowEngine().terminate(workflowId, reason, request.expectedRunId);
      getLogger().info(
        { workflowId, runId: request.expectedRunId, reason, kind },
        'recover_cr.terminated',
      );
      return 'terminated';
    } catch (error) {
      if (!(error instanceof WorkflowRunClosedError)) throw error;
      // Closed between the describe and the terminate: terminated by someone else, or by itself.
      const now = await getWorkflowEngine().describeRun(workflowId);
      if (now?.runId === request.expectedRunId && now.status === 'terminated') return 'already';
      return refused(kind, 'STALE', now?.runId ?? null, 'The run closed before it was terminated.');
    }
  }

  // Why `cannot_replay` may not terminate the named run now — it closed by itself, another run is
  // current, or its workflow task does not fail — or null when it may.
  private async replayRefusal(
    cr: ChangeRequest,
    run: WorkflowRun,
    request: RecoveryRequest,
    kind: RecoveryKind,
  ): Promise<RecoveryOutcome | null> {
    if (run.status !== 'running') {
      return refused(
        kind,
        'STALE',
        run.runId,
        `Its run ${run.runId} is ${run.status}: it closed by itself.`,
      );
    }
    const health = await this.healthOf(cr.id);
    if (health === null) return refused(kind, 'TEMPORAL_UNREACHABLE', run.runId, UNREACHABLE);
    if (health.runId !== null && health.runId !== request.expectedRunId) {
      return refused(kind, 'STALE', health.runId, staleWords(request.expectedRunId, health.runId));
    }
    if ((await this.causeNow(cr.id, health)) !== 'cannot_replay') {
      return refused(
        kind,
        'NO_CAUSE',
        run.runId,
        'Its workflow task does not fail now; nothing was done.',
      );
    }
    return null;
  }

  // The change request again, from its first step (or `from`'s, a redo's — a CR step or a step
  // inside a phase), in the next generation's run. Each step is idempotent or finds its own earlier
  // result, so a repeat after a crash finishes it. `kind`: the redo's (`redoFrom`); else what the
  // old run's end makes it.
  private async finishRestart(
    cr: ChangeRequest,
    old: WorkflowRun,
    frozen: RecordedDefinition,
    request: Pick<RecoveryRequest, 'by' | 'audit'>,
    terminatedNow: boolean,
    from: RestartFrom,
    answerKind: RestartedAnswer['kind'],
  ): Promise<RecoveryOutcome> {
    const { key, target } = from;
    await this.clearRestartSessions(cr.id, old.generation ?? 0, key);
    const executionId = request.audit?.executionId ?? null;
    const tickets = await getInteractiveTicketService().cancelPending(
      cr.id,
      `superseded by ${supersededBy(answerKind)}: run ${old.runId} restarted`,
    );
    // The redo the old run would have prepared for a restart from that step: the branch back to
    // before it — from the first step, started over on the target branch's head — the phases
    // superseded when it is at or before them (or, inside a phase, that phase and the ones after
    // it reset). Filed once per execution.
    const filed = await fileRedoRequest(
      {
        changeRequestId: cr.id,
        // Filed on the definition the row and the state still agree on: its preview reads both.
        definition: frozen,
        target,
        instructions: from.instructions,
        updateBase: from.updateBase,
        previewToken: from.previewToken,
        by: request.by,
        executionId,
      },
      // No run to signal: the new run starts below, at that step.
      () => Promise.resolve(),
    );
    const redoNumber = filed.request.number;
    const definition = await this.adopted(cr.id, key, frozen, from.adopt);
    // A restart (not a redo) from the first CR step says so, as it always has.
    const fromWords =
      answerKind !== 'redo' && key === firstStepKeyOf(definition) ? 'its first step' : target.label;
    const generation = (old.generation ?? 0) + 1;
    const { seed, released, clearedPrefixes } = await reserveRestartSeed(
      cr.id,
      key,
      generation,
      definition,
    );
    // Prepared against the reserved seed with the phase rows its suffix clears, for every target as
    // the workflow's own redo hands them (v9 `applyRedo`): `applyRedoEffects` supersedes or resets
    // them first, checked against the state already cleared — even when an update from the base
    // then conflicts and stops the git preparation, so the new run never meets a phase left
    // completed.
    const prepared = await prepareRedo(
      {
        changeRequestId: cr.id,
        stepIndex: target.stepIndex,
        phaseId: target.phaseId,
        keepRunWhenApplied: startsOver(definition, target),
        ...(await phaseEffectsOf(cr.id, seed, key, filed.request.id, clearedPrefixes)),
      },
      {
        requests: getRedoRequests(),
        git: getGitService(),
        phases: getPhaseService(),
        changeRequests: getChangeRequestService(),
        repositories: getRepositoryService(),
        records: getActivityRecordRepository(),
        runs: getRunHistory(),
        crChanges: getCrChangeNotifier(),
      },
    );
    // From the first step it starts over: every earlier run closed and kept
    // (_plans/activity-data-model.md Phase 6), before the new run makes any fact of its own.
    const startOver = startsOver(definition, target) && prepared.outcome === 'applied';
    if (startOver) {
      await closeEarlierRuns(cr, filed.request.requestedAt, { keepIntakeDocuments: true });
    }
    const run = await this.runOf(cr, request.by, startOver ? filed.request.id : null, seed);
    // The new run's progress, written to the store before the workflow starts: the workflow reads it
    // there (one-cr-store 8.3), its input carries ids only.
    await seedForRun(seed, run);
    const workflowId = workflowIdFor(cr.id);
    // Its stop point (_plans/mvp-rework/10-cr-orchestration.md): the run starts again from its first
    // step and `freezeSettings` cannot carry the stop. Not released yet: it gets the stop frozen on
    // its row (never the live setting) and stops again after its detailed design. Released: no
    // stop, and the claim is kept, so the row still reads implementing.
    const stopAfter = frozenStopAfter(cr, definition);
    const storedStop = await getCrStore().read(cr.id);
    const stopSource = storedStop?.view.control?.stop.source ?? {
      kind: 'unknown' as const,
    };
    if (stopAfter !== null) await getChangeRequestService().resetStopPoint(cr.id, released);
    try {
      await getWorkflowEngine().startCrWorkflow({
        changeRequestId: cr.id,
        correlationId: randomUUID(),
        definition: definition.cr,
        phaseDefinition: definition.phase,
        definitionHash: definition.hash,
        scopeContext: await getScopeContextResolver().resolve(cr.id),
        // The values it froze at its start (`freezeSettings` keeps the first values).
        settings: await freezeSettings(cr.id, cr.repositoryId),
        generation,
        continues: true,
        ...(run !== null && { run }),
        restartOf: old.runId,
        ...(stopAfter !== null && !released && { stopAfter, stopSource }),
      });
    } catch (error) {
      if (!(error instanceof WorkflowAlreadyStartedError)) throw error;
      const now = await getWorkflowEngine().describeRun(workflowId);
      if (now?.restartOf !== old.runId) throw error;
      return restarted(
        cr,
        old.runId,
        now,
        { ...NO_EFFECTS, ticketsCancelled: tickets.length },
        'reused',
        { redoNumber, kind: answerKind, fromWords },
      );
    }
    await getCrChangeNotifier().bump(cr.id, 'cr.started');
    const started = await getWorkflowEngine().describeRun(workflowId);
    return restarted(
      cr,
      old.runId,
      started,
      { ...NO_EFFECTS, terminated: terminatedNow, ticketsCancelled: tickets.length },
      'done',
      { redoNumber, generation, kind: answerKind, fromWords },
    );
  }

  // The run the next generation runs in (_plans/activity-data-model.md 3.1). A start-over (a redo
  // from the first step that was applied, `startOver`'s request) opens the next run, idempotent by
  // its request: a repeat after a crash, before or after the workflow's start, finds the same run.
  // Its number is past the seed's run, which is the workflow's start-over signal (`seedRun`): the
  // new run's rounds start empty. Any other recovery — a later step, or a first step whose
  // preparation did not apply — carries on in the current run: the change request's current run,
  // else the seed's (both the same but for a state from before run history, which has none). Null
  // when neither knows one: the workflow then keeps the seed as it is.
  private async runOf(
    cr: ChangeRequest,
    by: RecoveryRequest['by'],
    startOverRequestId: string | null,
    seed: CrProgressState,
  ): Promise<number | null> {
    if (startOverRequestId !== null) {
      const opened = await getRecordPlacement().openRun({
        changeRequestId: cr.id,
        cause: { kind: 'restart', redoRequestId: startOverRequestId },
        startedBy: actorId(by),
      });
      crLogger(cr.id).info(
        { run: opened.number, redoRequestId: startOverRequestId },
        'cr.redo.run_opened',
      );
      return opened.number;
    }
    const current = await getRunHistory().currentRun(cr.id);
    return current?.number ?? seed.run ?? null;
  }

  // The definition the next run starts on: `adopt` recorded on the row, or the frozen one. The row
  // and the state disagree on its hash from here until the seed is reserved — right after, with
  // nothing between that reads both (every CR read checks they agree).
  private async adopted(
    crId: string,
    key: string,
    frozen: RecordedDefinition,
    adopt: RecordedDefinition | null,
  ): Promise<RecordedDefinition> {
    if (adopt === null || adopt.hash === frozen.hash) return frozen;
    await getChangeRequestService().recordDefinition(crId, adopt);
    crLogger(crId).info(
      { stepKey: key, was: frozen.hash, now: adopt.hash },
      'cr.redo.current_definition_recorded',
    );
    return adopt;
  }

  // The sessions of the steps the restart runs again: from the step `key` names on.
  private async clearRestartSessions(crId: string, generation: number, key: string): Promise<void> {
    const checkpoint = await getCrStateReader().read(crId);
    if (checkpoint === null) throw new Error('Recovery requires a state checkpoint');
    if (checkpoint.state.generation <= generation) {
      const clearing = clearFor(checkpoint.state, {
        kind: 'recover_restart',
        targetStepKey: key,
        reservedGeneration: generation + 1,
      });
      await clearRedoSessions(
        crId,
        clearedStepPrefixes(checkpoint.state, clearing.effects.clearAnchorsFor),
      );
    }
  }

  // The cancel the terminated run never ran. Each step is idempotent, so a repeat finishes it.
  private async finishCancel(
    cr: ChangeRequest,
    runId: string,
    request: RecoveryRequest,
    terminatedNow: boolean,
  ): Promise<RecoveryOutcome> {
    const kind: RecoveryKind = 'terminate_and_cancel';
    const reason = `cancelled by recover_cr: run ${runId} could not replay its history`;
    const projected = await getCrStateReader().read(cr.id);
    if (projected === null) throw new Error('Recovery requires a CrState checkpoint');
    const next = await cancelledCrState(
      projected.state,
      `recover:${runId}:park`,
      this.deps.now().toISOString(),
    );
    const write = await getCrStateProjection().project(next, next.correlationId, reason);
    if (write.outcome === 'stale')
      throw new Error('Recovery checkpoint advanced after termination');
    if (write.event !== undefined) await getEventPublisher().publish(write.event);
    const changed = write.outcome === 'applied';
    // Deterministic per run: a repeat publishes the same id, and the publisher drops the copy.
    const ticketsCancelled = await finishCrCancellation(
      cr.id,
      {
        eventId: `recover:${workflowIdFor(cr.id)}:${runId}:cancelled`,
        type: 'cr.workflow.cancelled',
        correlationId: request.audit?.executionId ?? runId,
        changeRequestId: cr.id,
        occurredAt: this.deps.now().toISOString(),
        data: { recoveredRunId: runId },
      },
      changed,
    );
    const effects: RecoveryEffects = {
      ...NO_EFFECTS,
      terminated: terminatedNow,
      cancelled: true,
      ticketsCancelled,
      // Kept for the failed grace, so the cancelled change request can be redone.
      worktreeRemoved: null,
    };
    const fresh = terminatedNow || changed;
    return {
      status: fresh ? 'done' : 'reused',
      kind,
      runId,
      says: fresh
        ? `Run ${runId} was terminated and CR-${String(cr.crNumber)} cancelled. Its worktree and branch are kept for the failed grace, so it can be redone.`
        : `Run ${runId} was already terminated and CR-${String(cr.crNumber)} cancelled; nothing was done again.`,
      effects,
    };
  }

  // ── the live checks ────────────────────────────────────────────────────────

  // The change request is started and not over, and its workflow's latest run is the one the
  // request named.
  private async liveRun(
    changeRequestId: string,
    request: RecoveryRequest,
    kind: RecoveryKind,
  ): Promise<Live> {
    const fail = (code: RecoveryRefusal, says: string, runId: string | null = null): Live => ({
      ok: false,
      outcome: refused(kind, code, runId, says),
    });
    const cr = await getChangeRequestService().findById(changeRequestId);
    if (!cr) return fail('NOT_FOUND', 'No change request of that id.');
    const status = await checkpointStatusOf(cr.id);
    if (status === 'draft') return fail('NOT_STARTED', 'A draft: no workflow was ever started.');
    let run: WorkflowRun | null;
    try {
      run = await getWorkflowEngine().describeRun(workflowIdFor(cr.id));
    } catch (error) {
      crLogger(cr.id, { op: 'recover_cr', kind }).warn(
        { err: error },
        'recovery.temporal_describe_failed',
      );
      return fail('TEMPORAL_UNREACHABLE', UNREACHABLE);
    }
    if (run === null) return fail('STALE', 'Temporal has no workflow for it.');
    // A restart of the named run already started: that run is this request's outcome.
    if (kind === 'terminate_and_restart' && run.restartOf === request.expectedRunId) {
      return {
        ok: false,
        outcome: restarted(cr, request.expectedRunId, run, NO_EFFECTS, 'reused', {
          redoNumber: null,
          kind: 'terminate_and_restart',
        }),
      };
    }
    if (run.runId !== request.expectedRunId) {
      return fail('STALE', staleWords(request.expectedRunId, run.runId), run.runId);
    }
    // Over already: only a cancel finishing after its own terminate may go on (`finishCancel`
    // answers `reused` then); anything else has nothing to recover.
    const finishing = kind === 'terminate_and_cancel' && run.status === 'terminated';
    if (isTerminalCrStatus(status) && !(finishing && status === 'cancelled')) {
      return fail('TERMINAL', `It is ${status}: nothing runs any more.`, run.runId);
    }
    return { ok: true, cr, run };
  }

  private async healthOf(changeRequestId: string): Promise<WorkflowHealth | null> {
    try {
      return await getWorkflowEngine().health(workflowIdFor(changeRequestId));
    } catch (error) {
      crLogger(changeRequestId, { op: 'recover_cr' }).warn(
        { err: error },
        'recovery.temporal_health_failed',
      );
      return null;
    }
  }

  // The cause the in-flight view's own rules see now, on fresh facts and this health.
  private async causeNow(
    changeRequestId: string,
    health: WorkflowHealth,
  ): Promise<RecoveryCause | null> {
    const [cr] = await this.deps.facts.byIds([changeRequestId]);
    if (cr === undefined) return null;
    const facts = await this.ruleFacts(cr, health);
    if (cannotReplay(facts) !== null) return 'cannot_replay';
    if (notPickedUp(facts) !== null) return 'not_picked_up';
    return null;
  }

  private async ruleFacts(cr: ChangeRequestFacts, health: WorkflowHealth): Promise<RuleFacts> {
    const names = await this.deps.activityNames();
    const projection = cr.projection ?? (await getCrStateReader().read(cr.id));
    if (projection === null) throw new Error('Recovery requires a state projection');
    const view = await loadCrStateView(projection, cr.definition);
    const currentIds = new Set(view.currentRecordIds);
    const current = {
      ...cr,
      projection,
      status: view.status,
      records: cr.records.filter((record) => currentIds.has(record.id)),
    };
    return {
      cr: current,
      now: this.deps.now(),
      step: currentStep(current, names, undefined, view),
      park: view.park,
      health,
      // The outage rule is not asked: recovery asks of one cause at a time.
      holdingCheck: null,
      names,
      thresholds: this.deps.thresholds,
    };
  }

  // ── the record ─────────────────────────────────────────────────────────────

  private audit(changeRequestId: string, request: RecoveryRequest, outcome: RecoveryOutcome): void {
    const kind =
      outcome.kind ??
      (request.cause === 'not_picked_up' ? 'restart_worker' : 'terminate_and_cancel');
    const result: ActionOutcome = outcome.status;
    emitAudit({
      type: 'cr.recovery_requested',
      subject: { changeRequestId },
      payload: {
        kind,
        cause: request.cause,
        runId: request.expectedRunId,
        by: actorId(request.by),
        result: outcome.status,
        refusal: outcome.status === 'refused' ? outcome.code : null,
        ...agentField(request.audit, result),
      },
    });
  }
}

const UNREACHABLE = 'Temporal could not be asked; nothing was done.';

function supersededBy(kind: RestartedAnswer['kind']): string {
  switch (kind) {
    case 'terminate_and_restart': {
      return 'recover_cr';
    }
    case 'redo': {
      return 'redo';
    }
  }
}

// The state key of the first CR step of a frozen definition — what Restart redoes from — or null
// when it names none.
export function firstStepKeyOf(definition: RecordedDefinition): string | null {
  const first = definition.cr.steps.at(0);
  return first === undefined ? null : stateStepKey({ phaseId: null, stepId: first.id });
}

// Today's definition when the redo asked for it (`currentDefinition`), why it cannot take it, or
// null when it did not ask.
async function currentDefinitionAsked(
  cr: ChangeRequest,
  frozen: RecordedDefinition,
  request: RedoFromRequest,
): Promise<RecordedDefinition | RedoRefusal | null> {
  if (request.currentDefinition !== true) return null;
  return currentDefinitionFor(cr, frozen, request.stepKey);
}

// The next generation's seed, cleared from `key` on (`clearFor`'s `recover_restart`) and reserved;
// or the one a restart that stopped in between already reserved. `released`: whether the stop
// point was passed before it. `definitionHash`: the definition the next run starts on — a redo on
// today's definition (`currentDefinition`) carries a new one, which no earlier transition saw.
async function reserveRestartSeed(
  crId: string,
  key: string,
  generation: number,
  definition: RecordedDefinition,
): Promise<{ seed: CrProgressState; released: boolean; clearedPrefixes: string[] | null }> {
  const projected = await getCrStateReader().read(crId);
  if (projected === null) throw new Error('Recovery requires a CrState checkpoint');
  const released = projected.state.control.stop.passed;
  const seed = projected.state;
  if (seed.generation === generation) return { seed, released, clearedPrefixes: null };
  if (seed.generation > generation) throw new Error('Recovery generation already superseded');
  const cleared = clearFor(
    seed,
    {
      kind: 'recover_restart',
      targetStepKey: key,
      reservedGeneration: generation,
      crSteps: definition.cr.steps,
    },
    pipelineOf(seed),
  );
  const clearedPrefixes = clearedStepPrefixes(seed, cleared.effects.invalidatedStepKeys);
  clearRedoRounds(cleared.state, clearedPrefixes);
  const kept = {
    ...preserveStopRelease(cleared.state, projected.state),
    definitionHash: definition.hash,
  };
  const reserved = await getCrStateProjection().reserveRestart(
    projected.generation,
    kept,
    kept.correlationId,
  );
  if (reserved.outcome === 'stale')
    throw new Error('Recovery checkpoint changed before generation reservation');
  return { seed: reserved.projection.state, released, clearedPrefixes };
}

// The seed the new run starts from, projected as the workflow will first project it. A start-over
// opens a run past the reserved seed's: the workflow's `seedRun` then takes the input's run and
// empties the rounds (and the redos that reset them), and projects that at the seed's own
// generation and sequence. The reserved row still held the old run's, so that first projection
// was the same identity with different content (`CrProjectionConflictError`) and the new run
// never moved. The new run's shape is projected here, one sequence on, before the workflow starts:
// its seed is then that state, `seedRun` finds its own run and changes nothing, and its first
// projection is idempotent. Any other recovery carries on in the seed's run: the seed as is. A
// repeat after a crash reads the amended seed back (`reserveRestartSeed`) and finds its run.
async function seedForRun(seed: CrProgressState, run: number | null): Promise<CrProgressState> {
  if (run === null || seed.run === run) return seed;
  if (seed.run !== undefined && run < seed.run) return seed;
  // `seedRun`'s rule: a seed from before run history takes the run, its rounds emptied only when
  // nothing in it has begun; a seed of an earlier run (always cleared here: only a start-over opens
  // a run) starts the new run with no rounds and no redos.
  const cleared =
    seed.phases.length === 0 && Object.values(seed.steps).every((step) => step.cycle === 0);
  const next: CrProgressState = { ...seed, seq: seed.seq + 1, run };
  if (seed.run !== undefined || cleared) next.rounds = {};
  if (seed.run !== undefined) delete next.roundRedos;
  const written = await getCrStateProjection().project(
    next,
    next.correlationId,
    'recovery restart: the new run',
  );
  if (written.outcome === 'stale')
    throw new Error('Recovery checkpoint changed before the new run was seeded');
  if (written.event !== undefined) await getEventPublisher().publish(written.event);
  return written.projection.state;
}

// A restart's phase effects, as the workflow's own redo hands them to `prepareRedo` (v9 `applyRedo`,
// `clearFor`'s effects), owned by the request and the reserved seed:
// - reset: the phases the seed still holds from `key` on — a phase step's own phase and every one
//   after it (pending in the seed);
// - superseded: the CR's active phase rows the seed no longer holds — a CR-level restart at or
//   before the phases step drops them from the cleared state (`clearSuffix`, `supersedesPhases`).
// Read from the seed and the rows, so a repeat after a crash names the same.
async function phaseEffectsOf(
  crId: string,
  seed: CrProgressState,
  key: string,
  requestId: string,
  clearedPrefixes: readonly string[] | null,
): Promise<{ phaseEffects: RedoPhaseEffects; clearStepPrefixes: string[] }> {
  const pipeline = pipelineOf(seed).steps;
  const at = pipeline.findIndex((entry) => entry.key === key);
  const suffix = pipeline.slice(Math.max(0, at));
  const resetPhaseIds = [
    ...new Set(suffix.flatMap((entry) => (entry.phaseId === null ? [] : [entry.phaseId]))),
  ];
  const held = new Set(seed.phases.map((phase) => phase.id));
  const rows = await getPhaseService().findByCrId(crId);
  const supersededPhaseIds = rows.map((row) => row.id).filter((id) => !held.has(id));
  return {
    clearStepPrefixes: [
      ...new Set([
        ...(clearedPrefixes ?? []),
        ...(await droppedRunSteps(crId, seed)),
        ...clearedStepPrefixes(
          seed,
          suffix.map((step) => step.key),
        ),
      ]),
    ],
    phaseEffects: {
      supersededPhaseIds,
      resetPhaseIds,
      owner: {
        requestId,
        generation: seed.generation,
        executionEpoch: seed.executionEpoch,
        seq: seed.seq,
        targetStepKey: key,
      },
    },
  };
}

// The current run's CR steps the seed no longer holds: steps the definition the next run starts on
// dropped. Read from the store, so a repeat after the reservation names them again.
async function droppedRunSteps(crId: string, seed: CrProgressState): Promise<string[]> {
  const stored = await getCrStore().read(crId);
  const view = stored?.view;
  const run = view?.runs?.find((one) => one.id === view.currentRunId);
  const held = new Set(Object.keys(seed.steps));
  return (run?.steps ?? [])
    .filter((step) => step.phaseNumber === null && !held.has(`cr/${step.stepKey}`))
    .map((step) => step.stepKey);
}

// What Temporal says of the running attempt before a redo terminates its run.
type AttemptView = 'live' | 'none' | 'unknown';

// A record's last sign of life: its last progress mark (every model turn and tool call, at most
// every 30 s), its last write, or its start — whichever is latest.
function lastSignOf(record: ActivityRecordRow): number {
  return Math.max(
    record.lastProgressAt?.getTime() ?? 0,
    record.updatedAt.getTime(),
    record.startedAt?.getTime() ?? 0,
  );
}

// Whether an activity record the change request's current state owns (its steps', its gates', a
// step's active executions) is still `in_progress`: the running attempt of its current generation.
// A record an earlier generation left behind is not its state's, and never waited for. With
// `aliveSince`, a record with no sign of life since then counts as dead.
async function attemptRunning(
  changeRequestId: string,
  aliveSince: number | null,
): Promise<boolean> {
  const projection = await getCrStateReader().read(changeRequestId);
  if (projection === null) return false;
  const owned = new Set<string>();
  for (const step of Object.values(projection.state.steps)) {
    for (const id of step.recordIds) owned.add(id);
    for (const id of Object.keys(step.activeExecutions ?? {})) owned.add(id);
  }
  for (const gate of Object.values(projection.state.gates)) {
    for (const id of gate.recordIds) owned.add(id);
  }
  const records = await getActivityRecordRepository().listForChangeRequest(changeRequestId);
  return records.some(
    (record) =>
      record.status === 'in_progress' &&
      owned.has(record.id) &&
      (aliveSince === null || lastSignOf(record) >= aliveSince),
  );
}

function frozenStopAfter(cr: ChangeRequest, definition: RecordedDefinition) {
  const declared = stopOf(cr.stopAfter);
  return definition.cr.steps.some(
    (step) =>
      (step.kind === 'activity' && step.activityType === declared) ||
      (step.kind === 'gate_cycle' && step.config.producerActivityType === declared),
  )
    ? declared
    : null;
}

function preserveStopRelease(seed: CrProgressState, prior: CrProgressState): CrProgressState {
  if (!prior.control.stop.passed) return seed;
  // Build the authorized reservation before it is projected; its new generation stays seq0.
  const kept = {
    ...seed,
    control: {
      ...seed.control,
      stop: { ...seed.control.stop, passed: true, releaseRef: prior.control.stop.releaseRef },
    },
  };
  assertCrState(kept);
  return kept;
}

async function checkpointStatusOf(crId: string) {
  const projection = await getCrStateReader().read(crId);
  if (projection === null) throw new CrProjectionUnavailableError(crId);
  return statusOf(projection.state);
}

function refused(
  kind: RecoveryKind | null,
  code: RecoveryRefusal,
  runId: string | null,
  says: string,
): RecoveryOutcome {
  return { status: 'refused', code, kind, runId, says };
}

interface RestartedAnswer {
  // The redo request the restart was prepared under; null when it is not known.
  redoNumber: number | null;
  // The new run's generation, when this call started it.
  generation?: number;
  kind: Extract<RecoveryKind, 'terminate_and_restart' | 'redo'>;
  // The step it restarted from, as its answer says it.
  fromWords?: string;
}

// A restart's answer: the run that replaced the old one (`terminate_and_restart`: recover_cr's;
// `redo`: a redo, its old run terminated now or ended before).
function restarted(
  cr: ChangeRequest,
  oldRunId: string,
  run: WorkflowRun | null,
  effects: RecoveryEffects,
  status: 'done' | 'reused',
  answer: RestartedAnswer,
): RecoveryOutcome {
  const { redoNumber, kind } = answer;
  const fromWords = answer.fromWords ?? 'its first step';
  const runId = run?.runId ?? null;
  const gen = answer.generation ?? run?.generation ?? null;
  const restart = { runId, generation: gen, redoRequestNumber: redoNumber };
  const crRef = `CR-${String(cr.crNumber)}`;
  const into = `in run ${runId ?? '(starting)'} (generation ${String(gen)})`;
  const verb = kind === 'redo' ? 'redone' : 'restarted';
  getLogger().info(
    {
      kind,
      oldRunId,
      newRunId: runId,
      generation: gen,
      reused: status === 'reused',
      ...(redoNumber !== null && { redoNumber }),
    },
    'recover_cr.restarted',
  );
  return {
    status,
    kind,
    runId: oldRunId,
    says:
      status === 'done'
        ? doneWords(kind, { crRef, oldRunId, fromWords, into, terminated: effects.terminated })
        : `${crRef} was already ${verb} from run ${oldRunId} in run ${runId ?? '(unknown)'}; nothing was done again.`,
    effects: { ...effects, restarted: restart },
  };
}

function doneWords(
  kind: RestartedAnswer['kind'],
  words: { crRef: string; oldRunId: string; fromWords: string; into: string; terminated: boolean },
): string {
  const { crRef, oldRunId, fromWords, into, terminated } = words;
  switch (kind) {
    case 'terminate_and_restart': {
      return `Run ${oldRunId} was terminated and ${crRef} restarted from ${fromWords} ${into}.`;
    }
    case 'redo': {
      const old = terminated ? `run ${oldRunId} was terminated` : `run ${oldRunId} had ended`;
      return `${crRef} was redone from ${fromWords} ${into}; ${old}, every step before it kept.`;
    }
  }
}

function staleWords(expected: string, actual: string): string {
  return `The request was made on run ${expected}; its workflow is on run ${actual} now. Nothing was done.`;
}

// What the terminated run's history says ended it.
function terminateReason(request: RecoveryRequest): string {
  const execution = request.audit?.executionId;
  const under = execution === null || execution === undefined ? '' : ` (execution ${execution})`;
  return `recover_cr: cannot_replay, ${request.action ?? 'cancel'}, by ${actorId(request.by)}${under}`;
}
