import type {
  CrWorkflowInput,
  StartCrWorkflowResult,
} from '../../../change-requests/core/domain/inputs.js';

export interface WorkflowSignalInput {
  workflowId: string;
  signal: string;
  args?: unknown[];
}

export interface WorkflowUpdateInput {
  workflowId: string;
  update: string;
  updateId: string;
  args: unknown[];
  deadlineMs: number;
}

// The server may already have accepted it. Retry the same durable input identity.
export class WorkflowUpdateUnconfirmedError extends Error {
  constructor(
    readonly workflowId: string,
    readonly updateId: string,
  ) {
    super(`workflow ${workflowId}: update ${updateId} is unconfirmed; retry the same input`);
    this.name = 'WorkflowUpdateUnconfirmedError';
  }
}

// Whether a workflow can still act on anything it is told.
//
// A Temporal workflow whose next workflow task keeps failing — a replay that
// diverges from the recorded history, most often because the workflow code
// changed under a run that was already in flight — accepts signals into its
// history and then never executes them. Every control an operator has (redo,
// pause, resume, cancel, a human verdict) reports success and does nothing.
// This is the one question that tells "stuck forever" apart from "busy", and
// it has to be asked BEFORE the API claims a signal landed.
export interface WorkflowHealth {
  stuck: boolean;
  // Temporal retries a failing workflow task forever; the attempt count is
  // how "forever" becomes visible. 1 means the task has not failed.
  attempt: number;
  // The failure Temporal recorded, when the history could be read for it.
  reason: string | null;
  // The activity the workflow waits on, as `describe()` returns it
  // (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a): what tells a
  // step no worker picked up from one that runs. `scheduledAt` is the current
  // attempt's, so a retry's backoff is not counted as waiting for a worker.
  // Null when none is pending, or the workflow could not be described.
  pending: PendingActivity | null;
  // The run `describe()` answered for: the identity of the execution this health is about, so
  // an act on it (`recover_cr`, _plans/change-request-agent-interface.md 4.4) can name the run it
  // was decided on and refuse when another run took its place. Null when the workflow could not
  // be described (closed long ago, unknown, unreachable).
  runId: string | null;
}

export interface PendingActivity {
  state: 'scheduled' | 'started';
  // The activity's type as Temporal scheduled it (`executeStep`, …). Absent when Temporal did not
  // say, or a test declared none.
  activityType?: string;
  scheduledAt: string;
  attempt: number;
  lastHeartbeatAt: string | null;
  // Why the last attempt failed, as Temporal recorded it on the pending activity
  // (_plans/failure-logging-and-diagnosis.md, 2.6): an activity in endless retries says why.
  // Absent on a first attempt, or when Temporal recorded none.
  lastFailure?: PendingActivityFailure;
}

// The last attempt's failure, bounded: the innermost message, which kind of failure it was, and
// what only Temporal knows (the ApplicationFailure type, retryability, the timeout type, the
// worker that ran it).
export interface PendingActivityFailure {
  message: string;
  // The thrown error's type: the ApplicationFailure type when Temporal converted it, else the
  // decoded error's name.
  type: string;
  failureKind: 'application' | 'timeout' | 'server' | 'cancelled' | 'terminated' | 'unknown';
  nonRetryable?: boolean;
  timeoutType?: string;
  lastWorkerIdentity?: string;
}

// The latest run of a workflow id, as Temporal describes it
// (_plans/change-request-agent-interface.md 4.4): which run it is and whether it is still open.
export type WorkflowRunStatus =
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'terminated'
  | 'continued_as_new'
  | 'timed_out'
  | 'unknown';

export interface WorkflowRun {
  runId: string;
  status: WorkflowRunStatus;
  // A restarted run (`recover_cr`): its generation and the run it replaced, from its start's
  // memo. Null on a first run.
  generation: number | null;
  restartOf: string | null;
}

export interface IWorkflowEngine {
  startCrWorkflow(input: CrWorkflowInput): Promise<StartCrWorkflowResult>;
  signal(input: WorkflowSignalInput): Promise<void>;
  // A missing or closed execution throws WorkflowRunClosedError; this says nothing about
  // whether the change request's work is complete.
  update<T>(input: WorkflowUpdateInput): Promise<T>;
  query<T>(workflowId: string, name: string): Promise<T>;
  cancel(workflowId: string): Promise<void>;
  // Never throws for a closed or unknown workflow — those are not stuck, they
  // are over, and every caller already has a story for that.
  health(workflowId: string): Promise<WorkflowHealth>;
  // The latest run of `workflowId`; null when Temporal has no workflow of that id. Throws when
  // Temporal cannot be asked: an act deciding on it must not guess.
  describeRun(workflowId: string): Promise<WorkflowRun | null>;
  // Ends the run outright: no cleanup, no cancel handler, no further workflow task — the one
  // way out for a run whose workflow task cannot replay (`recover_cr`, plan 4.4). With `runId`,
  // only that run is terminated; a run that already closed throws `WorkflowRunClosedError`.
  terminate(workflowId: string, reason: string, runId?: string): Promise<void>;
}

// An Update or terminate found the execution already closed (or never there).
export class WorkflowRunClosedError extends Error {
  constructor(
    readonly workflowId: string,
    readonly runId: string | undefined,
    options?: ErrorOptions,
  ) {
    const run = runId === undefined ? '' : ` run ${runId}`;
    super(`workflow ${workflowId}${run} is not running`, options);
    this.name = 'WorkflowRunClosedError';
  }
}

let _impl: IWorkflowEngine | undefined;

export function registerWorkflowEngine(impl: IWorkflowEngine): void {
  _impl = impl;
}

export function getWorkflowEngine(): IWorkflowEngine {
  if (!_impl) {
    throw new Error('IWorkflowEngine not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetWorkflowEngine(): void {
  _impl = undefined;
}
