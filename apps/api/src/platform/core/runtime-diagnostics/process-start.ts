import { randomUUID } from 'node:crypto';
import { processRuntimeOperations, runtimeOperationContext } from './operations.js';

interface ObservedChild {
  once(event: 'error', listener: (error: Error) => void): unknown;
  once(event: 'close', listener: (code: number | null, signal: string | null) => void): unknown;
}

// The caller supplies a fixed operation name, never argv, environment or output.
// Transport closure owns runtime; synchronous spawn time is measured separately.
export function observeProcessStart<T extends ObservedChild>(operation: string, start: () => T): T {
  const id = randomUUID();
  const startedAt = Date.now();
  const started = performance.now();
  const { correlationId, sweepRunId } = runtimeOperationContext();
  const stopTracking = processRuntimeOperations.track({
    id,
    kind: 'process',
    operation,
    ...(correlationId ? { correlationId } : {}),
    ...(sweepRunId ? { sweepRunId } : {}),
  });
  try {
    const child = start();
    const spawnMs = performance.now() - started;
    let failed = false;
    child.once('error', () => {
      failed = true;
    });
    child.once('close', (code, signal) => {
      stopTracking();
      processRuntimeOperations.record({
        id,
        kind: 'process',
        ...(sweepRunId ? { sweepRunId } : {}),
        operation,
        state: signal === null && code === 0 && !failed ? 'completed' : 'failed',
        startedAt,
        endedAt: Date.now(),
        runMs: performance.now() - started,
        queuedMs: 0,
        processes: 1,
        spawnMs,
        ...(correlationId ? { correlationId } : {}),
      });
    });
    return child;
  } catch (error) {
    stopTracking();
    processRuntimeOperations.record({
      id,
      kind: 'process',
      ...(sweepRunId ? { sweepRunId } : {}),
      operation,
      state: 'failed',
      startedAt,
      endedAt: Date.now(),
      runMs: performance.now() - started,
      queuedMs: 0,
      processes: 0,
      spawnMs: performance.now() - started,
      ...(correlationId ? { correlationId } : {}),
    });
    throw error;
  }
}

// Node's promisified execFile starts synchronously and settles after output closes.
// Preserve its Promise/result/error; observe only the fixed adapter operation name.
export function observeProcessPromise<T>(operation: string, start: () => Promise<T>): Promise<T> {
  const id = randomUUID();
  const startedAt = Date.now();
  const started = performance.now();
  const ids = runtimeOperationContext();
  const stopTracking = processRuntimeOperations.track({ id, kind: 'process', operation, ...ids });
  let spawnMs: number;
  const record = (state: 'completed' | 'failed', processes: number): void => {
    stopTracking();
    processRuntimeOperations.record({
      id,
      kind: 'process',
      operation,
      ...ids,
      state,
      startedAt,
      endedAt: Date.now(),
      runMs: performance.now() - started,
      queuedMs: 0,
      spawnMs,
      processes,
    });
  };
  try {
    const result = start();
    spawnMs = performance.now() - started;
    // silent-catch-ok: the unchanged promise returns its error to the caller; this only observes failure.
    void result.then(
      () => {
        record('completed', 1);
      },
      () => {
        // silent-catch-ok: the unchanged Promise still rejects to the caller; this handler only observes it.
        record('failed', 1);
      },
    );
    return result;
  } catch (error) {
    spawnMs = performance.now() - started;
    record('failed', 0);
    throw error;
  }
}
