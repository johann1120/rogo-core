import type { Connection } from '@temporalio/client';

import type { ReadinessOutcome } from '../../core/domain/system-status.js';
import type { IReadinessCheck } from '../../core/ports/ReadinessCheck.port.js';

// "Is anything listening on the queue this api starts workflows on?"
//
// The task queue is one per workflow code version — `rogo-v<WORKFLOW_VERSION>`
// (CLAUDE.md, "Workflow code edits") — so an api and a worker on different
// versions is a system where every change request is accepted and nothing ever
// runs it. That is exactly the "looks healthy, fails at the first change
// request" failure this whole plan exists for.
//
// NON-BLOCKING: a worker restarting is seconds of no pollers, and refusing work
// for that is worse than the failure it guards. It reports `degraded` and names
// the queue.
export class TemporalWorkerQueueCheck implements IReadinessCheck {
  readonly id = 'temporal.worker_queue';
  readonly title = 'A worker is polling the expected task queue';
  readonly blocking = false;

  constructor(
    private readonly conn: Connection,
    private readonly namespace: string,
    private readonly taskQueue: string,
  ) {}

  async run(): Promise<ReadinessOutcome> {
    const described = await this.conn.workflowService.describeTaskQueue({
      namespace: this.namespace,
      taskQueue: { name: this.taskQueue },
    });
    const pollers = described.pollers.length;
    if (pollers > 0) return { passed: true };
    return {
      passed: false,
      detail: `no worker is polling '${this.taskQueue}' — workflows start and never run`,
    };
  }
}
