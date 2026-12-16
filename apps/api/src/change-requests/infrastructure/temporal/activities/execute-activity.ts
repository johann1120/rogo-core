// Thin wrapper around IActivityExecutor.execute. The executor already opens
// a correlationStore frame; withCorrelation here is redundant but kept for
// consistency with the other activities (P4-D12 / P5-D11).
//
// Idempotency (P9b-Task4): Temporal retries re-invoke this fn with the SAME
// `activityId` but an incremented `attempt`. We derive a deterministic
// ActivityRecord id from (workflowId, activityId) — `activityRecordIdFor`, the
// same derivation the audit interceptor uses — and pass `attempt`, so the
// executor upserts ONE row across all retries instead of inserting a new row
// (and re-firing the `started` event) each time.

import { activityInfo, Context } from '@temporalio/activity';

import type { AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import { innermostMessageOf } from '../../../../agent-execution/core/domain/error-detail.js';
import { crLogger, getLogger } from '../../../../logger.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import {
  ActivityCancelledError,
  anchorWriteFailureOf,
  anchorWriteInterruptionMessage,
  isLeaseLostInterruption,
  WorkerInterruptedError,
} from '../../../core/domain/cancellation.js';
import type { ExecuteActivityInput } from '../../../core/domain/inputs.js';
import { interruptionMessage, interruptionOf } from '../../../core/domain/interruption.js';
import type { StepInterruption, StepInterruptionCause } from '../../../core/domain/workflow.js';
import { executionEpochOfArg, generationOfArg } from '../../../core/domain/workflow-generation.js';
import type { ExecuteActivityResult } from '../../../core/ports/ActivityExecutor.port.js';
import { activityRecordIdFor, allocatedActivityRecordId } from '../activity-record-id.js';
import { withCorrelation } from './_correlation.js';
import { withAttemptLifecycle } from './attempt-lifecycle.js';

// Kept where its callers import it from.
export { heartbeatIntervalMs } from './attempt-lifecycle.js';

// ExecuteActivityInput now carries `priorComments` directly (Phase 7), so the
// fn input is just an alias kept for call-site stability.
export type ExecuteActivityFnInput = ExecuteActivityInput;

export interface ExecuteActivityFnResult {
  activityRecordId: string;
  result: AgentResult;
  // Set when the worker shut down under the run (_plans/mvp-rework/01-session-resume.md,
  // Decision 7): the result is then `failed` with the interruption's message, and the workflow
  // parks the step as interrupted instead of as an error. Beside `result`, not in its
  // `outputData`: an interruption is no `ActivityOutput`.
  interrupted?: StepInterruption;
}

// Temporal retry metadata for this invocation, or null outside an activity
// context (unit callers) — in which case the executor falls back to insert.
export function retryIdentity(
  input: unknown,
): { recordId: string; attempt: number; workflowId: string } | null {
  try {
    const info = activityInfo();
    const wfId = info.workflowExecution?.workflowId;
    // One definition, shared with the audit interceptor — see activity-record-id.ts. A restarted
    // run's generation rides on the input (`workflow-generation-interceptor.ts`).
    const recordId =
      allocatedActivityRecordId(input) ??
      activityRecordIdFor(info, generationOfArg(input), executionEpochOfArg(input));
    if (!wfId || recordId === null) return null;
    return { recordId, attempt: info.attempt, workflowId: wfId };
  } catch {
    // silent-catch-ok: probe — outside an activity there is no record to name
    return null;
  }
}

// Logs the limits this attempt runs under, once at its start, so a timeout in
// the logs can be read against the values the workflow froze. A no-op outside
// an activity context.
function logAttemptTimeouts(input: ExecuteActivityFnInput, intervalMs: number): void {
  try {
    const info = Context.current().info;
    getLogger().info(
      {
        changeRequestId: input.changeRequestId,
        activityType: input.activityType,
        attempt: info.attempt,
        startToCloseTimeoutMs: info.startToCloseTimeoutMs,
        heartbeatTimeoutMs: info.heartbeatTimeoutMs ?? null,
        heartbeatIntervalMs: intervalMs,
      },
      'activity.attempt.timeouts',
    );
  } catch {
    // silent-catch-ok: probe — outside a Temporal activity there is nothing to log
  }
}

// Whether Temporal cancelled this attempt because the worker is shutting down (after its
// `shutdownGraceTime`), rather than because someone asked. Read through the attempt's own
// context, taken while the activity runs: the cancel's listener fires outside it. Never true
// outside an activity context.
const NEVER = (): boolean => false;

function shutdownProbe(): () => boolean {
  let context: Context;
  try {
    context = Context.current();
  } catch {
    // silent-catch-ok: probe — outside an activity there is no worker shutdown to see
    return NEVER;
  }
  return () => context.cancellationDetails?.workerShutdown === true;
}

// The step's result when the run was interrupted under it — the worker shut down, or the run lost
// its session lease: a `failed` run marked `interrupted`, returned rather than thrown, so the
// attempt completes and the workflow parks it interrupted (a park the Dispatcher resumes). The
// executor has closed the record `failed` and the session's driver has written the anchor
// `interrupted` and released its lease before this is returned (the abort runs through both first).
//
// A lost lease that was really the save of the run's session failing after it ran (a
// `SessionAnchorWriteError` in the chain) keeps its cause, `lease_lost` — the workflow and the
// Dispatcher treat it as one — but the message names the save and its innermost error
// (_plans/cr-diagnosis-finds-the-cause.md 1.2).
// What of the executor's result crosses into the workflow: all of it but the run's `session`. The
// session is the run's own record — its raw turns with every tool call's input, its transcript,
// its model requests and the whole resolved prompt — which the executor has filed on the
// attempt's rows before it returns; the workflow reads none of it. It made CR-18's detailed design
// consolidator's completion 4 MB (its prompt holds the members' designs, its turns every submit's
// full input), which Temporal's frontend refuses: "Complete result exceeds size limit."
export function resultForWorkflow(executed: ExecuteActivityResult): ExecuteActivityFnResult {
  const result: AgentResult = { ...executed.result };
  delete result.session;
  return { ...executed, result };
}

function interruptedResult(
  input: ExecuteActivityFnInput,
  recordId: string,
  cause: StepInterruptionCause,
  error: unknown,
): ExecuteActivityFnResult {
  const anchorWrite = cause === 'lease_lost' ? anchorWriteFailureOf(error) : null;
  const message =
    anchorWrite === null
      ? interruptionMessage(cause)
      : anchorWriteInterruptionMessage(innermostMessageOf(anchorWrite));
  return {
    activityRecordId: recordId,
    result: { status: 'failed', outputData: null, artifacts: [], errorMessage: message },
    interrupted: interruptionOf(cause, input),
  };
}

// Why the run was interrupted, when it was: the worker's shutdown (the abort's reason), or a lost
// session lease (the driver's error, which no abort of this attempt carries).
function interruptionCauseOf(error: unknown, signal: AbortSignal): StepInterruptionCause | null {
  if (signal.reason instanceof WorkerInterruptedError) return 'worker_shutdown';
  if (isLeaseLostInterruption(error)) return 'lease_lost';
  return null;
}

// When this attempt is killed: its schedule time plus its start-to-close
// timeout (the start is later, so this errs early), or the whole activity's
// schedule-to-close bound when that comes first. Null outside an activity
// context or when neither timeout is set. The headless runner sends its
// deadline nudge a margin before it (headless-completion-checks 7b).
function attemptDeadline(): number | null {
  try {
    const info = Context.current().info;
    const bounds = [
      info.startToCloseTimeoutMs > 0
        ? info.currentAttemptScheduledTimestampMs + info.startToCloseTimeoutMs
        : null,
      info.scheduleToCloseTimeoutMs > 0
        ? info.scheduledTimestampMs + info.scheduleToCloseTimeoutMs
        : null,
    ].filter((at): at is number => at !== null);
    return bounds.length === 0 ? null : Math.min(...bounds);
  } catch (error) {
    getLogger().debug({ err: error }, 'activity.attempt.deadline_unknown');
    return null;
  }
}

export function makeExecuteActivityFn(ports: Pick<WorkerPorts, 'executor'>) {
  return function executeActivityFn(
    input: ExecuteActivityFnInput,
  ): Promise<ExecuteActivityFnResult> {
    return withCorrelation(input.correlationId, async () => {
      // system-processing-status Phase 4 — NO readiness gate here, deliberately.
      //
      // The plan asks the worker to "refuse new work at the activity's first
      // line". It cannot: every invocation of this activity belongs to a
      // workflow that has ALREADY started, so there is no new work to refuse
      // here — `WorkflowEngine.startCrWorkflow` is the seam that stops that.
      // And this proxy runs `maximumAttempts: 1` (cr-workflow.ts), so a throw
      // is not a retry that waits out the outage: the step returns `failed` and
      // the workflow PARKS the CR. A gate here would therefore halt in-flight
      // work — which the plan's own Decision forbids — and it would halt runs
      // whose own assignment is perfectly fine, because some OTHER activity is
      // the one nobody assigned. The blast radius is wrong.
      //
      // A step that really has nobody assigned still fails on its own terms,
      // with `NoAgentAssignedError` naming that activity.

      // The fn input IS ExecuteActivityInput — pass it through whole (a field-by-
      // field rebuild here once silently dropped `stepId`), augmented with the
      // retry identity so the executor stays idempotent across Temporal retries.
      // `workflowId` is the CREATING workflow's id, verbatim — interactive
      // tickets store it so resolve signals target the right workflow (§2.2).
      const id = retryIdentity(input);

      // Cancellation is real: Temporal's cancellationSignal → our own
      // AbortController → executor → AgentContext.signal → the SDK subprocess.
      // The signal rides as the second argument, never on the wire DTO.
      // A worker shutdown aborts with `WorkerInterruptedError` (an `ActivityCancelledError`, so
      // every cancel handling holds): the session's driver keeps the anchor, and the attempt
      // returns an interrupted result below instead of throwing.
      // Every other reason is a cancel — `CANCELLED`, and `NOT_FOUND` too: the change request's
      // run closed before this attempt heard of it (the workflow does not wait for the attempt),
      // so there is nobody left to deliver to. Both abort with `ActivityCancelledError`: the
      // executor closes the record `failed`, the attempt throws and the worker reports it
      // cancelled, never retried.
      const workerShuttingDown = shutdownProbe();
      const deadlineAt = attemptDeadline();
      return await withAttemptLifecycle(
        {
          cancelReason: () =>
            workerShuttingDown() ? new WorkerInterruptedError() : new ActivityCancelledError(),
          onStart: (intervalMs) => {
            logAttemptTimeouts(input, intervalMs);
          },
        },
        async (signal) => {
          try {
            return resultForWorkflow(
              await ports.executor.execute(
                id
                  ? {
                      ...input,
                      recordId: id.recordId,
                      attempt: id.attempt,
                      workflowId: id.workflowId,
                    }
                  : input,
                { signal, ...(deadlineAt !== null && { deadlineAt }) },
              ),
            );
          } catch (error) {
            // Only with a retry identity: it names the record the executor closed. Outside a
            // Temporal activity there is no worker to shut down.
            const cause = interruptionCauseOf(error, signal);
            if (cause !== null && id !== null) {
              getLogger().info(
                {
                  changeRequestId: input.changeRequestId,
                  activityType: input.activityType,
                  activityRecordId: id.recordId,
                  cause,
                  err: error,
                },
                'activity.interrupted',
              );
              return interruptedResult(input, id.recordId, cause, error);
            }
            // Logged where the attempt's identity is still in hand (failure-logging-and-
            // diagnosis 2.6): past this throw Temporal keeps only the message.
            crLogger(input.changeRequestId, {
              activityType: input.activityType,
              ...(id !== null && { activityRecordId: id.recordId, attempt: id.attempt }),
            }).warn({ err: error }, 'activity.execute.failed');
            throw error;
          }
        },
      );
    });
  };
}
