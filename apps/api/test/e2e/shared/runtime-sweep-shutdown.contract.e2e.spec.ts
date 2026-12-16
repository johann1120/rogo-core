import { expect, it } from 'vitest';
import { processRuntimeOperations } from '../../../src/platform/core/runtime-diagnostics/operations.js';
import { startSweep } from '../../../src/run-context.js';

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

it('reports uncooperative work still running at its deadline and refuses every later tick', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let starts = 0;
  let signal: AbortSignal | undefined;
  const name = 'runtime_real_shutdown_proof';
  const sweep = startSweep({
    name,
    intervalMs: 10,
    initial: true,
    overlap: 'skip',
    shutdown: 'abort',
    work: (_input, abort) => {
      starts++;
      signal = abort;
      return held;
    },
  });
  try {
    await pause(1);
    expect(starts).toBe(1);
    expect(await sweep.drain(5)).toEqual({ running: 1, timedOut: true });
    expect(signal?.aborted).toBe(true);
    await sweep.run();
    await pause(25);
    expect(starts).toBe(1);
    release();
    expect(await sweep.drain(100)).toEqual({ running: 0, timedOut: false });
    expect(
      processRuntimeOperations
        .read()
        .filter((row) => row.kind === 'sweep' && row.operation === name),
    ).toHaveLength(1);
  } finally {
    release();
    await sweep.drain(100);
  }
});

it('records a real timer callback failure once and drains its registration', async () => {
  const name = 'runtime_real_failed_sweep_proof';
  const sweep = startSweep({
    name,
    intervalMs: 1000,
    initial: true,
    overlap: 'skip',
    shutdown: 'drain',
    work: () => Promise.reject(new Error('owned controlled sweep failure')),
  });
  try {
    await pause(10);
    expect(await sweep.drain(100)).toEqual({ running: 0, timedOut: false });
    expect(
      processRuntimeOperations
        .read()
        .filter((row) => row.kind === 'sweep' && row.operation === name),
    ).toMatchObject([{ state: 'failed' }]);
  } finally {
    await sweep.drain(100);
  }
});
