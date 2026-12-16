// J4 — create/tear-down the Temporal Schedule that drives the invariant monitor.
// Off unless intervalMs > 0. Idempotent: a pre-existing schedule is left as-is
// (ScheduleAlreadyRunning is swallowed) so repeated boots don't error. Returns a
// stop() that deletes the schedule on shutdown.

import { Client, type Connection, ScheduleOverlapPolicy } from '@temporalio/client';

import { getLogger } from '../../../logger.js';

export interface InvariantMonitorScheduleOptions {
  namespace: string;
  taskQueue: string;
  intervalMs: number;
  maximumAttempts?: number;
}

const SCHEDULE_ID = 'invariant-monitor';

export async function ensureInvariantMonitorSchedule(
  connection: Connection,
  opts: InvariantMonitorScheduleOptions,
): Promise<() => Promise<void>> {
  if (opts.intervalMs <= 0) {
    getLogger().info('invariant.monitor.schedule.disabled');
    return () => Promise.resolve();
  }
  const client = new Client({ connection, namespace: opts.namespace });
  try {
    await client.schedule.create({
      scheduleId: SCHEDULE_ID,
      spec: { intervals: [{ every: opts.intervalMs }] },
      action: {
        type: 'startWorkflow',
        workflowType: 'invariantMonitorWorkflow',
        taskQueue: opts.taskQueue,
        workflowId: 'invariant-monitor-run',
        ...(opts.maximumAttempts !== undefined && {
          args: [{ maximumAttempts: opts.maximumAttempts }],
        }),
      },
      policies: { overlap: ScheduleOverlapPolicy.SKIP },
    });
    getLogger().info({ intervalMs: opts.intervalMs }, 'invariant.monitor.schedule.created');
  } catch (error) {
    // Already exists (redeploy). Keep it, but point its action at the queue
    // THIS worker serves: after a WORKFLOW_VERSION bump the old schedule would
    // otherwise keep starting runs on `rogo-v<N-1>`, which nobody serves.
    getLogger().info({ err: error }, 'invariant.monitor.schedule.exists');
    await client.schedule.getHandle(SCHEDULE_ID).update((previous) => ({
      ...previous,
      action: {
        ...previous.action,
        taskQueue: opts.taskQueue,
        ...(opts.maximumAttempts !== undefined && {
          args: [{ maximumAttempts: opts.maximumAttempts }],
        }),
      },
    }));
    getLogger().info({ taskQueue: opts.taskQueue }, 'invariant.monitor.schedule.retargeted');
  }
  return async () => {
    try {
      await client.schedule.getHandle(SCHEDULE_ID).delete();
    } catch (error) {
      // Best-effort teardown.
      getLogger().debug({ err: error }, 'invariant.monitor.schedule.delete_failed');
    }
  };
}
