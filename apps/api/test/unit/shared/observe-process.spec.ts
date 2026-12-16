import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  configureRuntimeOperationExecution,
  processRuntimeOperations,
} from '../../../src/platform/core/runtime-diagnostics/operations.js';
import { observeProcessStart } from '../../../src/platform/core/runtime-diagnostics/process-start.js';
import { currentRunIds, withRunContext } from '../../../src/run-context.js';

describe('process start observations', () => {
  afterEach(() => {
    configureRuntimeOperationExecution({});
  });
  it('measures one start through close without arguments or secrets', () => {
    // eslint-disable-next-line unicorn/prefer-event-target -- ChildProcess exposes EventEmitter.
    const child = new EventEmitter() as ChildProcess;
    const start = vi.fn(() => child);
    configureRuntimeOperationExecution({ correlationId: () => currentRunIds().correlationId });
    const before = processRuntimeOperations.read().length;
    const result = withRunContext({ correlationId: 'sweep:test' }, () =>
      observeProcessStart('verification', start),
    );
    expect(result).toBe(child);
    expect(start).toHaveBeenCalledTimes(1);
    expect(processRuntimeOperations.read()).toHaveLength(before);
    child.emit('close', 0, null);
    const last = processRuntimeOperations.read().at(-1);
    expect(last).toMatchObject({
      operation: 'verification',
      kind: 'process',
      state: 'completed',
      processes: 1,
      correlationId: 'sweep:test',
    });
    expect(last?.spawnMs).toBeGreaterThanOrEqual(0);
  });
  it('preserves synchronous errors and records failures without error content', () => {
    const error = new Error('secret-value');
    expect(() =>
      observeProcessStart('verification', () => {
        throw error;
      }),
    ).toThrow(error);
    expect(processRuntimeOperations.read().at(-1)).toMatchObject({ processes: 0, state: 'failed' });
    expect(JSON.stringify(processRuntimeOperations.read().at(-1))).not.toContain('secret-value');
  });
});

it.each([
  'before',
  'after',
] as const)('does not lose work when stage telemetry fails %s the callback', async (when) => {
  const { observeRuntimeOperation } = await import(
    '../../../src/platform/core/runtime-diagnostics/operations.js'
  );
  configureRuntimeOperationExecution({
    run: async (_operation, callback) => {
      if (when === 'after') await callback();
      throw new Error('tracing unavailable');
    },
  });
  const work = vi.fn(() => Promise.resolve('kept'));
  try {
    expect(await observeRuntimeOperation('test.stage', work)).toBe('kept');
    expect(work).toHaveBeenCalledOnce();
  } finally {
    configureRuntimeOperationExecution({});
  }
});

it('observes promisified launches without changing their promise, payload or rejection', async () => {
  const { observeProcessPromise } = await import(
    '../../../src/platform/core/runtime-diagnostics/process-start.js'
  );
  const output = Promise.resolve({ stdout: 'secret-body' });
  expect(observeProcessPromise('docker.objects', () => output)).toBe(output);
  expect(await output).toEqual({ stdout: 'secret-body' });
  expect(processRuntimeOperations.read().at(-1)).toMatchObject({
    operation: 'docker.objects',
    processes: 1,
    state: 'completed',
  });
  expect(JSON.stringify(processRuntimeOperations.read().at(-1))).not.toContain('secret-body');
  const error = new Error('private failure');
  const failed = Promise.reject(error);
  expect(observeProcessPromise('docker.objects', () => failed)).toBe(failed);
  await expect(failed).rejects.toThrow(error);
  expect(processRuntimeOperations.read().at(-1)?.state).toBe('failed');
});
