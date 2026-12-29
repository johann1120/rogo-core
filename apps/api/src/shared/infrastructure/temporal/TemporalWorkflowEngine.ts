// Implements IWorkflowEngine via @temporalio/client. The workflow function
// is referenced by type-only import — the actual code is bundled into the
// worker, never imported by the engine process.

import { truncate } from '@rogo/api-schemas/primitives';
import {
  Client,
  type Connection,
  WorkflowExecutionAlreadyStartedError,
  type WorkflowExecutionDescription,
  type WorkflowExecutionStatusName,
  WorkflowNotFoundError,
  WorkflowUpdateRPCTimeoutOrCancelledError,
} from '@temporalio/client';
import { DefaultFailureConverter, defaultPayloadConverter } from '@temporalio/common';
import type {
  CrWorkflowInput,
  StartCrWorkflowResult,
} from '../../../change-requests/core/domain/inputs.js';
import {
  GENERATION_MEMO_KEY,
  generationOf,
  RESTART_OF_MEMO_KEY,
} from '../../../change-requests/core/domain/workflow-generation.js';
import { workflowIdFor } from '../../../change-requests/core/domain/workflow-id.js';
import type { crWorkflow } from '../../../change-requests/infrastructure/temporal/workflows/index.js';
import { getLogger } from '../../../logger.js';
import { otelClientInterceptors } from '../../../platform/infrastructure/otel/temporalInterceptors.js';
import { WorkflowAlreadyStartedError } from '../../core/domain/errors.js';
import {
  type IWorkflowEngine,
  type PendingActivity,
  type PendingActivityFailure,
  type WorkflowHealth,
  type WorkflowRun,
  WorkflowRunClosedError,
  type WorkflowRunStatus,
  type WorkflowSignalInput,
  type WorkflowUpdateInput,
  WorkflowUpdateUnconfirmedError,
} from '../../core/ports/WorkflowEngine.port.js';
import { describeTemporalFailure } from './describe-temporal-failure.js';
import { changeRequestIdOf } from './temporal-runtime-logger.js';

export interface TemporalWorkflowEngineOptions {
  namespace: string;
  taskQueue: string;
}

// How long `health` waits for Temporal to describe a workflow. The in-flight
// view asks it of every running change request, and it must never be slow
// when Temporal is down, which is when that page matters most
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a).
export const DESCRIBE_DEADLINE_MS = 2000;
export const LAST_FAILURE_DEADLINE_MS = 2000;
const LAST_FAILURE_PAGE_EVENTS = 10;

export class TemporalWorkflowEngine implements IWorkflowEngine {
  private readonly client: Client;

  constructor(
    connection: Connection,
    private readonly options: TemporalWorkflowEngineOptions,
  ) {
    // I1 — OTel client interceptors (when enabled) seed the trace on
    // workflow.start and inject W3C context into the workflow header. Undefined
    // when OTel is off, leaving the Client identical to before.
    const interceptors = otelClientInterceptors();
    this.client = new Client({
      connection,
      namespace: options.namespace,
      ...(interceptors ? { interceptors } : {}),
    });
  }

  async startCrWorkflow(input: CrWorkflowInput): Promise<StartCrWorkflowResult> {
    const workflowId = workflowIdFor(input.changeRequestId);
    try {
      await this.client.workflow.start<typeof crWorkflow>('crWorkflow', {
        workflowId,
        taskQueue: this.options.taskQueue,
        args: [input],
        // A restarted run's generation, where its activities' interceptor and `describeRun` read
        // it (`domain/workflow-generation.ts`). A first run has no memo, as before.
        ...(input.generation === undefined ? {} : { memo: restartMemo(input) }),
      });
      getLogger().info(
        {
          workflowId,
          changeRequestId: input.changeRequestId,
          generation: input.generation ?? 0,
          ...(input.restartOf !== undefined && { restartOf: input.restartOf }),
          taskQueue: this.options.taskQueue,
        },
        'temporal.workflow.started',
      );
      return { workflowId, correlationId: input.correlationId };
    } catch (error) {
      if (error instanceof WorkflowExecutionAlreadyStartedError) {
        getLogger().debug(
          { workflowId, changeRequestId: input.changeRequestId },
          'temporal.workflow.already_started',
        );
        throw new WorkflowAlreadyStartedError(workflowId);
      }
      getLogger().warn(
        { workflowId, changeRequestId: input.changeRequestId, err: error },
        'temporal.workflow.start_failed',
      );
      throw error;
    }
  }

  async signal(input: WorkflowSignalInput): Promise<void> {
    const handle = this.client.workflow.getHandle(input.workflowId);
    const ids = idsOf(input.workflowId);
    try {
      await handle.signal(input.signal, ...(input.args ?? []));
    } catch (error) {
      getLogger().warn(
        { ...ids, signal: input.signal, err: error },
        'temporal.workflow.signal_failed',
      );
      throw error;
    }
    getLogger().debug({ ...ids, signal: input.signal }, 'temporal.workflow.signalled');
  }

  async update<T>(input: WorkflowUpdateInput): Promise<T> {
    const handle = this.client.workflow.getHandle(input.workflowId);
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new WorkflowUpdateUnconfirmedError(input.workflowId, input.updateId));
      }, input.deadlineMs);
    });
    const ids = { ...idsOf(input.workflowId), update: input.update, updateId: input.updateId };
    const started = Date.now();
    try {
      const result = await Promise.race([
        this.client.withDeadline(Date.now() + input.deadlineMs, () =>
          input.args.length === 0
            ? handle.executeUpdate<T, []>(input.update, { updateId: input.updateId })
            : handle.executeUpdate<T, [unknown, ...unknown[]]>(input.update, {
                args: input.args as [unknown, ...unknown[]],
                updateId: input.updateId,
              }),
        ),
        deadline,
      ]);
      getLogger().debug({ ...ids, ms: Date.now() - started }, 'temporal.workflow.updated');
      return result;
    } catch (error) {
      const unconfirmed =
        error instanceof WorkflowUpdateRPCTimeoutOrCancelledError ||
        error instanceof WorkflowUpdateUnconfirmedError;
      getLogger().warn(
        { ...ids, ms: Date.now() - started, deadlineMs: input.deadlineMs, err: error },
        unconfirmed ? 'temporal.workflow.update_unconfirmed' : 'temporal.workflow.update_failed',
      );
      if (error instanceof WorkflowUpdateRPCTimeoutOrCancelledError)
        throw new WorkflowUpdateUnconfirmedError(input.workflowId, input.updateId);
      if (error instanceof WorkflowNotFoundError)
        throw new WorkflowRunClosedError(input.workflowId, undefined, { cause: error });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async query<T>(workflowId: string, name: string): Promise<T> {
    const handle = this.client.workflow.getHandle(workflowId);
    try {
      const answer = await handle.query<T>(name);
      getLogger().debug({ ...idsOf(workflowId), query: name }, 'temporal.workflow.queried');
      return answer;
    } catch (error) {
      // An unknown or closed workflow is a normal read for a caller polling a CR (debug).
      if (error instanceof WorkflowNotFoundError)
        getLogger().debug(
          { ...idsOf(workflowId), query: name },
          'temporal.workflow.query_not_found',
        );
      else
        getLogger().warn(
          { ...idsOf(workflowId), query: name, err: error },
          'temporal.workflow.query_failed',
        );
      throw error;
    }
  }

  async cancel(workflowId: string): Promise<void> {
    const handle = this.client.workflow.getHandle(workflowId);
    try {
      await handle.cancel();
    } catch (error) {
      getLogger().warn({ ...idsOf(workflowId), err: error }, 'temporal.workflow.cancel_failed');
      throw error;
    }
    getLogger().debug(idsOf(workflowId), 'temporal.workflow.cancel_requested');
  }

  // A workflow whose next task keeps failing is not slow — it is finished
  // moving, and every signal sent to it lands in history and never executes.
  // Temporal exposes this as a pending workflow task past its first attempt;
  // there is no other way to tell it apart from a workflow that is busy.
  async health(workflowId: string): Promise<WorkflowHealth> {
    let description: WorkflowExecutionDescription;
    try {
      description = await this.describeWithin(workflowId, DESCRIBE_DEADLINE_MS);
    } catch (error) {
      // Closed, unknown, unreachable, or no answer in time. None of those is
      // stuck — the callers have their own story for each, and inventing
      // `stuck: true` here would send them down the wrong one. A closed or
      // unknown workflow is a normal read (debug); anything else is Temporal
      // not answering, and says why (failure-logging-and-diagnosis 2.6).
      if (error instanceof WorkflowNotFoundError)
        getLogger().debug({ workflowId, err: error }, 'temporal.health.not_found');
      else getLogger().warn({ workflowId, err: error }, 'temporal.health.describe_failed');
      return { stuck: false, attempt: 1, reason: null, pending: null, runId: null };
    }
    const attempt = description.raw.pendingWorkflowTask?.attempt ?? 1;
    const pending = pendingActivityOf(description.raw.pendingActivities ?? []);
    const runId = description.runId;
    if (attempt <= 1) return { stuck: false, attempt, reason: null, pending, runId };
    return {
      stuck: true,
      attempt,
      reason: await this.lastTaskFailure(workflowId, runId),
      pending,
      runId,
    };
  }

  // The latest run, under the same deadline as `health`. Unknown is null; anything else that
  // keeps Temporal from answering throws.
  async describeRun(workflowId: string): Promise<WorkflowRun | null> {
    try {
      const description = await this.describeWithin(workflowId, DESCRIBE_DEADLINE_MS);
      const memo = new Map(Object.entries(description.memo ?? {}));
      const restartOf = memo.get(RESTART_OF_MEMO_KEY);
      return {
        runId: description.runId,
        status: runStatusOf(description.status.name),
        generation: generationOf(memo.get(GENERATION_MEMO_KEY)) ?? null,
        restartOf: typeof restartOf === 'string' && restartOf !== '' ? restartOf : null,
      };
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return null;
      throw error;
    }
  }

  // `recover_cr` (_plans/change-request-agent-interface.md 4.4). A handle on the named run
  // terminates that run only: a run that took its place since is never touched.
  async terminate(workflowId: string, reason: string, runId?: string): Promise<void> {
    const handle = this.client.workflow.getHandle(workflowId, runId);
    try {
      await handle.terminate(reason);
      getLogger().warn({ workflowId, runId, reason }, 'temporal.workflow.terminated');
    } catch (error) {
      if (error instanceof WorkflowNotFoundError)
        throw new WorkflowRunClosedError(workflowId, runId);
      throw error;
    }
  }

  // `describe()` with a deadline. The gRPC deadline cancels the call itself;
  // the timer is what holds the answer to `ms` whatever the transport does —
  // the client's retry interceptor can be asleep between two attempts when
  // the deadline passes, and only wakes to find it gone.
  private describeWithin(workflowId: string, ms: number): Promise<WorkflowExecutionDescription> {
    const handle = this.client.workflow.getHandle(workflowId);
    return this.answerWithin(`describe ${workflowId}`, ms, () => handle.describe());
  }

  private async answerWithin<T>(what: string, ms: number, ask: () => Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`${what}: no answer within ${String(ms)} ms`));
      }, ms);
    });
    try {
      return await Promise.race([this.client.withDeadline(Date.now() + ms, ask), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  // The reason is not on the pending-task info — only the attempt count is —
  // so it has to be read out of the history's last `WorkflowTaskFailed`.
  // Fetched only once a workflow is already known to be stuck, so the cost
  // lands on the rare path rather than on every status poll.
  private async lastTaskFailure(workflowId: string, runId: string): Promise<string | null> {
    const until = Date.now() + LAST_FAILURE_DEADLINE_MS;
    try {
      let nextPageToken: Uint8Array | undefined;
      do {
        const token = nextPageToken;
        const page = await this.answerWithin(
          `history of ${workflowId}`,
          Math.max(1, until - Date.now()),
          () =>
            this.client.workflowService.getWorkflowExecutionHistoryReverse({
              namespace: this.options.namespace,
              execution: { workflowId, runId },
              maximumPageSize: LAST_FAILURE_PAGE_EVENTS,
              ...(token === undefined ? {} : { nextPageToken: token }),
            }),
        );
        for (const event of page.history?.events ?? []) {
          const failed = event.workflowTaskFailedEventAttributes;
          if (failed) return failed.failure?.message ?? String(failed.cause ?? 'unknown');
        }
        nextPageToken = page.nextPageToken.length > 0 ? page.nextPageToken : undefined;
      } while (nextPageToken !== undefined);
      return null;
    } catch (error) {
      getLogger().warn({ workflowId, err: error }, 'temporal.health.history_failed');
      return null;
    }
  }
}

// The ids a client-side line carries: the workflow, and its change request when it is one.
function idsOf(workflowId: string): { workflowId: string; changeRequestId?: string } {
  const changeRequestId = changeRequestIdOf(workflowId);
  return changeRequestId === undefined ? { workflowId } : { workflowId, changeRequestId };
}

function restartMemo(input: CrWorkflowInput): Record<string, unknown> {
  return {
    [GENERATION_MEMO_KEY]: input.generation,
    ...(input.restartOf === undefined ? {} : { [RESTART_OF_MEMO_KEY]: input.restartOf }),
  };
}

function runStatusOf(name: WorkflowExecutionStatusName): WorkflowRunStatus {
  switch (name) {
    case 'RUNNING':
    case 'PAUSED': {
      return 'running';
    }
    case 'COMPLETED': {
      return 'completed';
    }
    case 'FAILED': {
      return 'failed';
    }
    case 'CANCELLED': {
      return 'cancelled';
    }
    case 'TERMINATED': {
      return 'terminated';
    }
    case 'CONTINUED_AS_NEW': {
      return 'continued_as_new';
    }
    case 'TIMED_OUT': {
      return 'timed_out';
    }
    default: {
      return 'unknown';
    }
  }
}

// ── The pending activity ────────────────────────────────────────────────────

// One entry of `describe()`'s `pendingActivities`, typed from the client's own
// copy of the protos (the package's `@temporalio/proto` is a different copy).
type PendingActivityInfo = NonNullable<
  WorkflowExecutionDescription['raw']['pendingActivities']
>[number];

// `PendingActivityState`, by number, for the same reason: the enum this
// package could import is not the type `describe()` returns.
const SCHEDULED = 1;
const STARTED = 2;
const CANCEL_REQUESTED = 3;

// The activity the workflow waits on. A gate round runs several at once: the
// one waiting longest for a worker when any is, else the one running longest.
function pendingActivityOf(infos: readonly PendingActivityInfo[]): PendingActivity | null {
  const all = infos.flatMap((info) => {
    const pending = pendingOf(info);
    return pending === null ? [] : [pending];
  });
  const scheduled = all.filter((p) => p.state === 'scheduled');
  const pool = scheduled.length > 0 ? scheduled : all;
  return pool.toSorted((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0] ?? null;
}

function pendingOf(info: PendingActivityInfo): PendingActivity | null {
  const state = stateOf(info);
  if (state === null) return null;
  const scheduledAt = currentAttemptScheduledMs(info) ?? msOf(info.lastStartedTime);
  if (scheduledAt === undefined) return null;
  const heartbeat = msOf(info.lastHeartbeatTime);
  const activityType = info.activityType?.name;
  return {
    state,
    ...(typeof activityType === 'string' && activityType !== '' && { activityType }),
    scheduledAt: new Date(scheduledAt).toISOString(),
    // No retry policy reads as 0 on the wire; that is the first attempt.
    attempt: Math.max(1, info.attempt ?? 1),
    lastHeartbeatAt: heartbeat === undefined ? null : new Date(heartbeat).toISOString(),
    ...lastFailureField(info),
  };
}

const MAX_FAILURE_MESSAGE_CHARS = 1024;
const MAX_IDENTITY_CHARS = 256;

// The last attempt's failure (failure-logging-and-diagnosis 2.6), decoded with the SDK's own
// converter (Rogo sets no custom one) and described like every other Temporal failure. A failure
// that will not decode still says its own message.
function lastFailureField(info: PendingActivityInfo): { lastFailure?: PendingActivityFailure } {
  const failure = info.lastFailure;
  if (failure === null || failure === undefined) return {};
  const identity = info.lastWorkerIdentity;
  const worker =
    typeof identity === 'string' && identity !== ''
      ? { lastWorkerIdentity: truncate(identity, MAX_IDENTITY_CHARS) }
      : {};
  let decoded: Error;
  try {
    decoded = new DefaultFailureConverter().failureToError(failure, defaultPayloadConverter);
  } catch (error) {
    getLogger().debug({ err: error }, 'temporal.failure.decode_failed');
    return {
      lastFailure: {
        message: truncate(failure.message ?? 'unknown failure', MAX_FAILURE_MESSAGE_CHARS),
        type: 'unknown',
        failureKind: 'unknown',
        ...worker,
      },
    };
  }
  const described = describeTemporalFailure(decoded);
  return {
    lastFailure: {
      message: truncate(described.message, MAX_FAILURE_MESSAGE_CHARS),
      type: described.applicationType ?? described.type,
      failureKind: described.failureKind,
      ...(described.nonRetryable !== undefined && { nonRetryable: described.nonRetryable }),
      ...(described.timeoutType !== undefined && { timeoutType: described.timeoutType }),
      ...worker,
    },
  };
}

function stateOf(info: PendingActivityInfo): PendingActivity['state'] | null {
  const state: number | null | undefined = info.state;
  switch (state) {
    case SCHEDULED: {
      return 'scheduled';
    }
    case STARTED: {
      return 'started';
    }
    // Cancelling: still where it was, picked up or not.
    case CANCEL_REQUESTED: {
      return info.lastStartedTime ? 'started' : 'scheduled';
    }
    // Paused from Temporal's side, or a state this code does not know: not
    // waiting for a worker, so nothing to say.
    default: {
      return null;
    }
  }
}

// When the CURRENT attempt was scheduled, so a retry's backoff is never
// counted as waiting for a worker. Temporal moves `scheduledTime` to each
// retry's dispatch; a newer server also says when a retry still in backoff
// will be dispatched (`nextAttemptScheduleTime`), and when the last attempt
// ended and how long it waits after it. Whichever of these the server sent,
// the latest is the earliest the current attempt could have been picked up.
function currentAttemptScheduledMs(info: PendingActivityInfo): number | undefined {
  const lastEnded = msOf(info.lastAttemptCompleteTime);
  const candidates = [
    msOf(info.scheduledTime),
    msOf(info.nextAttemptScheduleTime),
    lastEnded === undefined ? undefined : lastEnded + (msOf(info.currentRetryInterval) ?? 0),
  ].filter((ms): ms is number => ms !== undefined);
  return candidates.length === 0 ? undefined : Math.max(...candidates);
}

// A protobuf Timestamp or Duration, in ms. `seconds` is a Long off the wire.
function msOf(
  time:
    | { seconds?: { toNumber(): number } | number | null; nanos?: number | null }
    | null
    | undefined,
): number | undefined {
  if (time === null || time === undefined) return undefined;
  const { seconds, nanos } = time;
  const whole = typeof seconds === 'number' ? seconds : (seconds?.toNumber() ?? 0);
  return whole * 1000 + Math.floor((nanos ?? 0) / 1_000_000);
}
