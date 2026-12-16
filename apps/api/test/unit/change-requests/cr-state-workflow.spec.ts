import { describe, expect, it } from 'vitest';

import {
  checkpointActivities,
  createCheckpoint,
} from '../../../src/change-requests/infrastructure/temporal/workflows/checkpoint.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('v9 checkpoint boundary', () => {
  it('projects an Update accepted during a write before releasing any waiter', async () => {
    const first = deferred<boolean>();
    const writing = deferred<boolean>();
    const state = { generation: 2, seq: 1, paused: false };
    const projected: (typeof state)[] = [];
    const checkpoint = createCheckpoint({
      current: () => state,
      assert: (state) => {
        expect(state.seq).toBeGreaterThan(0);
      },
      project: async (candidate) => {
        projected.push(candidate);
        if (candidate.seq === 1) {
          writing.resolve(true);
          await first.promise;
        }
      },
    });
    const caller = checkpoint();
    await writing.promise;
    state.paused = true;
    state.seq = 2;
    const concurrent = checkpoint();
    first.resolve(true);
    await Promise.all([caller, concurrent]);
    expect(projected).toEqual([
      { generation: 2, seq: 1, paused: false },
      { generation: 2, seq: 2, paused: true },
    ]);
  });

  it('retries a failed projection without treating the revision as committed', async () => {
    let attempts = 0;
    const checkpoint = createCheckpoint({
      current: () => ({ generation: 1, seq: 3 }),
      assert: (state) => {
        expect(state.seq).toBeGreaterThan(0);
      },
      project: () => {
        attempts += 1;
        if (attempts === 1) return Promise.reject(new Error('database unavailable'));
        return Promise.resolve();
      },
    });
    await expect(checkpoint()).rejects.toThrow('database unavailable');
    await checkpoint();
    await checkpoint();
    expect(attempts).toBe(2);
  });

  it('asserts before scheduling and scopes activity identity across continue-as-new', async () => {
    const calls: string[] = [];
    const scheduled: object[] = [];
    const activities = checkpointActivities(
      {
        execute: (input: { changeRequestId: string }) => {
          calls.push('execute');
          scheduled.push(input);
          return Promise.resolve('done');
        },
      },
      () => {
        calls.push('checkpoint');
        return Promise.resolve();
      },
      () => 4,
    );
    expect(await activities.execute({ changeRequestId: 'cr-1' })).toBe('done');
    expect(calls).toEqual(['checkpoint', 'execute']);
    expect(scheduled).toEqual([{ changeRequestId: 'cr-1', workflowExecutionEpoch: 4 }]);
  });
});
