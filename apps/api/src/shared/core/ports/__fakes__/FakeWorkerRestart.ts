// The worker restart requests in memory — the same decision as `RedisWorkerRestart`
// (`decideWorkerRestart`), without the atomicity a single-threaded fake does not need.

import {
  decideWorkerRestart,
  type IWorkerRestart,
  type NewWorkerRestartRequest,
  type WorkerRestartAsk,
  type WorkerRestartRequest,
} from '../WorkerRestart.port.js';

export class FakeWorkerRestart implements IWorkerRestart {
  // Every request recorded, oldest first.
  readonly requests: WorkerRestartRequest[] = [];

  request(input: NewWorkerRestartRequest): Promise<WorkerRestartAsk> {
    const ask = decideWorkerRestart(this.requests.at(-1) ?? null, input);
    if (ask.status === 'requested') this.requests.push(ask.request);
    return Promise.resolve(ask);
  }

  latest(): Promise<WorkerRestartRequest | null> {
    return Promise.resolve(this.requests.at(-1) ?? null);
  }
}
