// The worker restart request in Redis (_plans/change-request-agent-interface.md 4.4): one key per
// task queue, `rogo:worker:restart:<queue>`, holding the last request as JSON. Both processes
// already hold a Redis client, and each stack has its own Redis (develop: database 1), so the key
// never reaches another stack's worker.
//
// The api writes it (`request`); the worker polls it (`watchWorkerRestart`) and, when the request
// is newer than its own boot, shuts down cleanly so its compose restart policy brings it back. A
// poll, not a pub/sub message: a worker that was busy, disconnected or restarting when the request
// landed still sees it, and a worker booted after it ignores it.
//
// The decision (`decideWorkerRestart`) is made on the value read, and written with a
// compare-and-set: of two requests at once, one writes and the other decides again on what it
// wrote — `reused` or `rate_limited`, never a second restart.

import type { Redis } from 'ioredis';

import { getLogger } from '../../../logger.js';
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import {
  decideWorkerRestart,
  type IWorkerRestart,
  type NewWorkerRestartRequest,
  type WorkerRestartAsk,
  type WorkerRestartRequest,
} from '../../core/ports/WorkerRestart.port.js';

export function workerRestartKey(taskQueue: string): string {
  return `rogo:worker:restart:${taskQueue}`;
}

// SET only when the key still holds what the caller read ('' for absent).
const COMPARE_AND_SET = `
local current = redis.call('GET', KEYS[1])
if (current or '') ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
return 1
`;

// A concurrent writer between our read and our write: decide again, at most this many times.
const MAX_ROUNDS = 5;

export class RedisWorkerRestart implements IWorkerRestart {
  private readonly key: string;

  constructor(
    private readonly client: Pick<Redis, 'get' | 'eval'>,
    taskQueue: string,
  ) {
    this.key = workerRestartKey(taskQueue);
  }

  async request(input: NewWorkerRestartRequest): Promise<WorkerRestartAsk> {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const raw = (await this.client.get(this.key)) ?? '';
      const ask = decideWorkerRestart(parseRequest(raw), input);
      if (ask.status !== 'requested') return ask;
      const written = await this.client.eval(
        COMPARE_AND_SET,
        1,
        this.key,
        raw,
        JSON.stringify(ask.request),
      );
      if (written === 1) return ask;
    }
    throw new Error(`worker restart request: ${this.key} kept changing; nothing recorded`);
  }

  async latest(): Promise<WorkerRestartRequest | null> {
    return parseRequest((await this.client.get(this.key)) ?? '');
  }
}

// A value this code did not write reads as no request: it can never restart a worker.
function parseRequest(raw: string): WorkerRestartRequest | null {
  if (raw === '') return null;
  try {
    const value = JSON.parse(raw) as Partial<WorkerRestartRequest>;
    if (typeof value.requestedAt !== 'string' || Number.isNaN(Date.parse(value.requestedAt))) {
      return null;
    }
    return {
      requestedAt: value.requestedAt,
      by: typeof value.by === 'string' ? value.by : 'unknown',
      reason: typeof value.reason === 'string' ? value.reason : '',
      executionId: typeof value.executionId === 'string' ? value.executionId : null,
    };
  } catch (error) {
    // Logged once per value, not on every poll that reads it again (run-logging 15.2).
    if (raw !== lastUnreadable) {
      lastUnreadable = raw;
      getLogger().warn({ err: error, bytes: raw.length }, 'worker_restart.request.unreadable');
    }
    return null;
  }
}

let lastUnreadable: string | null = null;

export interface WorkerRestartWatch {
  // When this process booted: only a request newer than it is acted on.
  bootAt: Date;
  everyMs: number;
  // Called once, with the request; the caller shuts the worker down.
  onRequest: (request: WorkerRestartRequest) => void;
  // A poll that failed: logged, and the next poll tries again.
  onError: (error: unknown) => void;
}

// Polls `latest()` every `everyMs` until a request newer than the boot is seen, then calls
// `onRequest` once and stops. Returns the stop.
export function watchWorkerRestart(
  restarts: Pick<IWorkerRestart, 'latest'>,
  watch: WorkerRestartWatch,
): () => void {
  // The poll reads `stopped` again after its await: the stop may have come in between.
  const state = { stopped: false, polling: false };
  const stoppedNow = (): boolean => state.stopped;
  const poll = async (): Promise<void> => {
    if (state.stopped || state.polling) return;
    state.polling = true;
    try {
      const latest = await restarts.latest();
      const newer = latest !== null && Date.parse(latest.requestedAt) > watch.bootAt.getTime();
      if (newer && !stoppedNow()) {
        state.stopped = true;
        sweep.stop();
        watch.onRequest(latest);
      }
    } catch (error) {
      noteSweepFailure();
      watch.onError(error);
    } finally {
      state.polling = false;
    }
  };
  const sweep = startSweep({
    name: 'worker_restart_watch',
    intervalMs: watch.everyMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: poll,
  });
  return () => {
    state.stopped = true;
    sweep.stop();
  };
}
