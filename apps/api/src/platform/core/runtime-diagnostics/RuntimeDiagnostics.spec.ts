import { afterEach, describe, expect, it, vi } from 'vitest';

import { DatabaseDiagnostics, type DatabaseSample } from './DatabaseDiagnostics.js';
import {
  configureRuntimeOperationExecution,
  observeRuntimeOperation,
  RuntimeOperations,
} from './operations.js';
import { RuntimeDiagnostics, type RuntimeSamplingSource } from './RuntimeDiagnostics.js';

const node = {
  rssBytes: 100,
  heapUsedBytes: 80,
  externalBytes: 20,
  activeHandles: 2,
  eventLoopMaxMs: 250,
  eventLoopP99Ms: 200,
  gcCount: 1,
  gcDurationMs: 10,
};
function fixture(source?: RuntimeSamplingSource) {
  let time = 1000;
  let callback: (() => void) | undefined;
  const cancel = vi.fn();
  const operations = new RuntimeOperations(3, () => time);
  const adapter = source ?? { start: vi.fn(), sample: vi.fn(() => node), stop: vi.fn() };
  const onSample = vi.fn();
  const diagnostics = new RuntimeDiagnostics({
    processName: 'worker',
    source: adapter,
    clock: () => time,
    operations,
    timer: {
      schedule: vi.fn((_ms, cb) => {
        callback = cb;
        return cancel;
      }),
    },
    onSample,
    staleAfterMs: 500,
  });
  return {
    diagnostics,
    adapter,
    cancel,
    operations,
    onSample,
    setTime: (value: number) => {
      time = value;
    },
    tick: () => callback?.(),
  };
}
afterEach(() => {
  vi.useRealTimers();
  configureRuntimeOperationExecution({});
});
describe('runtime sampler ownership', () => {
  it('starts once, samples independently of readers and prevents late ticks after stop', () => {
    const f = fixture();
    expect(f.diagnostics.read().status).toBe('missing');
    f.diagnostics.start();
    f.diagnostics.start();
    f.diagnostics.read();
    f.diagnostics.read();
    expect(f.adapter.start).toHaveBeenCalledTimes(1);
    expect(f.adapter.sample).toHaveBeenCalledTimes(1);
    expect(f.onSample).toHaveBeenCalledWith(expect.objectContaining({ status: 'fresh' }), true);
    f.diagnostics.stop();
    f.diagnostics.stop();
    f.tick();
    f.diagnostics.start();
    expect(f.cancel).toHaveBeenCalledTimes(1);
    expect(f.adapter.stop).toHaveBeenCalledTimes(1);
    expect(f.adapter.sample).toHaveBeenCalledTimes(1);
    expect(f.diagnostics.read().status).toBe('disabled');
  });
  it('reports staleness, failure and sink failure without claiming healthy data', () => {
    const sample = vi.fn(() => node);
    const f = fixture({
      start() {
        /* fake source has no resources */
      },
      sample,
      stop() {
        /* fake source has no resources */
      },
    });
    f.diagnostics.start();
    f.setTime(2000);
    expect(f.diagnostics.read().status).toBe('stale');
    sample.mockImplementation(() => {
      throw new Error('private detail');
    });
    f.onSample.mockImplementation(() => {
      throw new Error('sink down');
    });
    expect(() => f.tick()).not.toThrow();
    expect(f.diagnostics.read()).toMatchObject({ status: 'unavailable', value: { node } });
    expect(JSON.stringify(f.diagnostics.read())).not.toContain('private');
  });
  it('attributes a delayed sample to all overlapping intervals without assuming one culprit', () => {
    const f = fixture();
    f.diagnostics.start();
    f.setTime(1100);
    const request = f.operations.begin({
      id: 'request-1',
      kind: 'request',
      operation: 'http',
      correlationId: 'r1',
    });
    const sweep = f.operations.begin({
      id: 'sweep-1',
      kind: 'sweep',
      operation: 'dispatch',
      correlationId: 's1',
    });
    f.setTime(1500);
    request();
    f.setTime(2500);
    f.tick();
    expect(f.diagnostics.read().value?.overlappingOperations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'request-1', correlationId: 'r1', endedAt: 1500 }),
        expect.objectContaining({ id: 'sweep-1', correlationId: 's1', endedAt: null }),
      ]),
    );
    sweep();
  });
  it('bounds retained active/completed operations and makes dropped intervals visible', () => {
    const f = fixture();
    const ends = Array.from({ length: 8 }, (_, id) =>
      f.operations.begin({ id: String(id), kind: 'stage', operation: 'x'.repeat(200) }),
    );
    expect(f.operations.readIntervals(0, 2000)).toHaveLength(3);
    expect(f.operations.droppedIntervals()).toBe(5);
    for (const end of ends) {
      end();
      end('failed');
    }
    expect(f.operations.read()).toHaveLength(3);
    expect(f.operations.read()[0]?.operation).toHaveLength(80);
  });
  it('aggregates by exact pass while bounded event history evicts observations', () => {
    const operations = new RuntimeOperations(2);
    operations.begin({
      id: 'a',
      kind: 'sweep',
      operation: 'dispatch',
      correlationId: 'sweep:dispatch',
      sweepRunId: 'pass-a',
    });
    operations.begin({
      id: 'b',
      kind: 'sweep',
      operation: 'dispatch',
      correlationId: 'sweep:dispatch',
      sweepRunId: 'pass-b',
    });
    for (let i = 0; i < 5; i++)
      operations.record({
        id: String(i),
        kind: 'git',
        operation: 'tree',
        state: 'completed',
        queuedMs: 1,
        runMs: 2,
        processes: 3,
        spawnMs: 4,
        sweepRunId: 'pass-a',
      });
    operations.record({
      id: 'other',
      kind: 'process',
      operation: 'runner',
      state: 'completed',
      queuedMs: 0,
      runMs: 1,
      processes: 1,
      spawnMs: null,
      sweepRunId: 'pass-b',
    });
    expect(operations.summarizeSweep('pass-a')).toEqual({
      operations: 5,
      processes: 15,
      spawnMs: 20,
      queuedMs: 5,
      runMs: 10,
      complete: true,
    });
    expect(operations.summarizeSweep('pass-b')).toMatchObject({
      operations: 1,
      processes: 1,
      spawnMs: null,
    });
    expect(operations.read()).toHaveLength(2);
  });
  it('stage execution preserves results/errors with one observation and context', async () => {
    const called = vi.fn();
    const run = async <T>(name: string, callback: () => Promise<T>): Promise<T> => {
      called(name);
      return await callback();
    };
    configureRuntimeOperationExecution({
      processName: 'api',
      run,
      correlationId: () => 'request-A',
    });
    expect(
      await observeRuntimeOperation('dispatch.lookup', () => Promise.resolve(7), { paths: 2 }),
    ).toBe(7);
    const error = new Error('failed');
    await expect(
      observeRuntimeOperation('dispatch.lookup', () => Promise.reject(error)),
    ).rejects.toBe(error);
    expect(called).toHaveBeenCalledTimes(2);
  });
});
const sample: DatabaseSample = {
  applicationPool: {
    applicationName: 'api/1/abc/application',
    max: 10,
    total: 10,
    idle: 0,
    waiting: 8,
  },
  diagnosticsPool: {
    applicationName: 'api/1/abc/diagnostics',
    max: 1,
    total: 1,
    idle: 1,
    waiting: 0,
  },
  transactions: { count: 2, idleCount: 1, oldestMs: 1000, oldestIdleMs: 1000 },
};
describe('database snapshots', () => {
  it('coalesces pending samples; reads/failure paths never query', async () => {
    let resolve!: (value: DatabaseSample) => void;
    const source = {
      sample: vi.fn(
        () =>
          new Promise<DatabaseSample>((done) => {
            resolve = done;
          }),
      ),
    };
    const diagnostics = new DatabaseDiagnostics({ source });
    const first = diagnostics.sample();
    const second = diagnostics.sample();
    expect(first).toBe(second);
    expect(diagnostics.read().status).toBe('missing');
    expect(source.sample).toHaveBeenCalledTimes(1);
    resolve(sample);
    await first;
    expect(diagnostics.read()).toMatchObject({ status: 'fresh', value: sample });
    diagnostics.read();
    expect(source.sample).toHaveBeenCalledTimes(1);
  });
  it('retains last pool state on failure, exposes stale/disabled and hides errors', async () => {
    let now = 100;
    const source = { sample: vi.fn(() => Promise.resolve(sample)) };
    const diagnostics = new DatabaseDiagnostics({ source, clock: () => now, staleAfterMs: 100 });
    await diagnostics.sample();
    now = 201;
    expect(diagnostics.read().status).toBe('stale');
    source.sample.mockRejectedValueOnce(new Error('secret SQL'));
    await diagnostics.sample();
    expect(diagnostics.read()).toMatchObject({ status: 'unavailable', value: sample });
    expect(JSON.stringify(diagnostics.read())).not.toContain('secret');
    diagnostics.stop();
    await diagnostics.sample();
    expect(source.sample).toHaveBeenCalledTimes(2);
    expect(diagnostics.read().status).toBe('disabled');
  });
  it('late sampling after stop cannot resurrect healthy diagnostics', async () => {
    let resolve!: (value: DatabaseSample) => void;
    const diagnostics = new DatabaseDiagnostics({
      source: {
        sample: () =>
          new Promise<DatabaseSample>((done) => {
            resolve = done;
          }),
      },
    });
    const pending = diagnostics.sample();
    diagnostics.stop();
    resolve(sample);
    await pending;
    expect(diagnostics.read()).toMatchObject({ status: 'disabled', value: null });
  });
});
