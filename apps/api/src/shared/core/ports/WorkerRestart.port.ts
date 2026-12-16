// "Restart the worker", as a request the api records and the worker acts on
// (_plans/change-request-agent-interface.md 4.4, `recover_cr` on `not_picked_up`).
//
// The api has no Docker socket, so it cannot restart a container. It records a request instead;
// the worker reads it, and when the request is newer than its own boot it shuts down cleanly
// (drains, then `process.exit(0)`) and its compose restart policy brings it back. One request per
// task queue: a `worker-prev` draining the previous queue is not restarted by a request about the
// current one.
//
// The store is the rate limit: a request within `minIntervalMs` of the last one is refused, and
// a request under the execution id of the last one is that request again (`reused`), never a
// second restart. Both are decided in one atomic step, so two approvals racing restart once.

export interface WorkerRestartRequest {
  // When it was asked for: the worker acts on a request newer than its boot.
  readonly requestedAt: string;
  // Who asked: a person's subject or `system:<id>`.
  readonly by: string;
  readonly reason: string;
  // The approval's execution id, when an approved act asked; null otherwise.
  readonly executionId: string | null;
}

export type WorkerRestartAsk =
  | { readonly status: 'requested'; readonly request: WorkerRestartRequest }
  // The last request carries this execution id: it is the same request, not made again.
  | { readonly status: 'reused'; readonly request: WorkerRestartRequest }
  // The last request is younger than the interval: nothing recorded.
  | {
      readonly status: 'rate_limited';
      readonly last: WorkerRestartRequest;
      readonly nextAt: string;
    };

export interface NewWorkerRestartRequest {
  readonly by: string;
  readonly reason: string;
  readonly executionId: string | null;
  readonly now: Date;
  readonly minIntervalMs: number;
}

export interface IWorkerRestart {
  request(input: NewWorkerRestartRequest): Promise<WorkerRestartAsk>;
  // The last request recorded, or null when there never was one.
  latest(): Promise<WorkerRestartRequest | null>;
}

// The decision both adapters make, on the last request: pure, so the Redis script and the fake
// can be held to the same words.
export function decideWorkerRestart(
  last: WorkerRestartRequest | null,
  input: NewWorkerRestartRequest,
): WorkerRestartAsk {
  if (last !== null) {
    if (input.executionId !== null && last.executionId === input.executionId) {
      return { status: 'reused', request: last };
    }
    const nextAt = Date.parse(last.requestedAt) + input.minIntervalMs;
    if (input.now.getTime() < nextAt) {
      return { status: 'rate_limited', last, nextAt: new Date(nextAt).toISOString() };
    }
  }
  return {
    status: 'requested',
    request: {
      requestedAt: input.now.toISOString(),
      by: input.by,
      reason: input.reason,
      executionId: input.executionId,
    },
  };
}

let _impl: IWorkerRestart | undefined;

export function registerWorkerRestart(impl: IWorkerRestart): void {
  _impl = impl;
}

export function getWorkerRestart(): IWorkerRestart {
  if (!_impl) {
    throw new Error('IWorkerRestart not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetWorkerRestart(): void {
  _impl = undefined;
}
