// A headless intake's run as Temporal sees it (_plans/intake-reruns-and-ask-about-intake.md, 2.1):
// its workflow `cr-intake-<id>` described, and its one pending activity read for progress. A run
// that no worker picked up in time, or whose activity stopped beating, is `unresponsive`; `stop`
// terminates it, since a new launch never replaces an open workflow.

import {
  Client,
  type Connection,
  type WorkflowExecutionDescription,
  WorkflowNotFoundError,
} from '@temporalio/client';
import { getLogger } from '../../../../logger.js';
import type {
  IntakeRunLiveness,
  IntakeRunState,
} from '../../../core/cr-intake/ports/IntakeRunState.port.js';

import { headlessIntakeWorkflowId } from './TemporalHeadlessIntakeLauncher.js';

export interface TemporalIntakeRunStateOptions {
  namespace: string;
  // The activity's heartbeat timeout as the settings hold it now (`intake.headless.*`).
  heartbeatTimeoutMs: () => Promise<number>;
  // How long a scheduled activity may wait for a worker before the run reads unresponsive.
  queuedTooLongMs?: number;
  // How long a describe may take before the run reads `unavailable`.
  describeTimeoutMs?: number;
  now?: () => number;
  // The client to ask, in place of one made on `connection`: a spec's stand-in for Temporal.
  client?: IntakeRunClient;
}

// What of the Temporal client this reads with.
export type IntakeRunClient = Pick<Client, 'workflow' | 'withDeadline'>;

const QUEUED_TOO_LONG_MS = 2 * 60_000;
const DESCRIBE_TIMEOUT_MS = 3000;
// `PendingActivityState`, by number (the enum the client's protos carry is not importable here).
const SCHEDULED = 1;
const STARTED = 2;

type PendingActivityInfo = NonNullable<
  WorkflowExecutionDescription['raw']['pendingActivities']
>[number];

export class TemporalIntakeRunState implements IntakeRunState {
  private readonly client: IntakeRunClient;
  private readonly now: () => number;

  constructor(
    connection: Connection,
    private readonly options: TemporalIntakeRunStateOptions,
  ) {
    this.client = options.client ?? new Client({ connection, namespace: options.namespace });
    this.now = options.now ?? Date.now;
  }

  async liveness(intakeId: string): Promise<IntakeRunLiveness> {
    const workflowId = headlessIntakeWorkflowId(intakeId);
    let description: WorkflowExecutionDescription;
    try {
      const ms = this.options.describeTimeoutMs ?? DESCRIBE_TIMEOUT_MS;
      description = await this.client.withDeadline(this.now() + ms, () =>
        this.client.workflow.getHandle(workflowId).describe(),
      );
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return 'closed';
      getLogger().warn({ workflowId, err: error }, 'cr_intake.run_state.unavailable');
      return 'unavailable';
    }
    if (description.status.name !== 'RUNNING') return 'closed';
    const pending = description.raw.pendingActivities?.[0];
    // Open with nothing pending: between its start and its activity's schedule — or no worker
    // took its first workflow task, which schedules nothing ever: unresponsive once too long.
    if (pending === undefined) {
      const started = description.startTime.getTime();
      const limit = this.options.queuedTooLongMs ?? QUEUED_TOO_LONG_MS;
      return this.now() - started > limit ? 'unresponsive' : 'queued';
    }
    return livenessOfActivity(pending, this.now(), {
      heartbeatTimeoutMs: await this.options.heartbeatTimeoutMs(),
      queuedTooLongMs: this.options.queuedTooLongMs ?? QUEUED_TOO_LONG_MS,
    });
  }

  async stop(intakeId: string, reason: string): Promise<void> {
    const workflowId = headlessIntakeWorkflowId(intakeId);
    try {
      await this.client.workflow.getHandle(workflowId).terminate(reason);
      getLogger().info({ workflowId, reason }, 'cr_intake.run_state.stopped');
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return;
      throw error;
    }
  }
}

// The pending activity's progress, as a run's liveness: waiting for a worker too long, or picked
// up but silent past its heartbeat timeout, is unresponsive.
export function livenessOfActivity(
  pending: PendingActivityInfo,
  now: number,
  limits: { heartbeatTimeoutMs: number; queuedTooLongMs: number },
): IntakeRunLiveness {
  const state = Number(pending.state);
  if (state === SCHEDULED) {
    const scheduled = timestampMs(pending.scheduledTime);
    return scheduled !== undefined && now - scheduled > limits.queuedTooLongMs
      ? 'unresponsive'
      : 'queued';
  }
  if (state === STARTED) {
    const beat = timestampMs(pending.lastHeartbeatTime) ?? timestampMs(pending.lastStartedTime);
    return beat !== undefined && now - beat > limits.heartbeatTimeoutMs
      ? 'unresponsive'
      : 'running';
  }
  return 'running';
}

// A protobuf Timestamp in ms; `seconds` is a Long off the wire.
function timestampMs(
  time:
    | { seconds?: { toNumber(): number } | number | null; nanos?: number | null }
    | null
    | undefined,
): number | undefined {
  if (time === null || time === undefined) return undefined;
  const whole = typeof time.seconds === 'number' ? time.seconds : (time.seconds?.toNumber() ?? 0);
  return whole * 1000 + Math.floor((time.nanos ?? 0) / 1_000_000);
}
