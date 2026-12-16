import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeSamplingSource } from '../../core/runtime-diagnostics/RuntimeDiagnostics.js';
import { NodeRuntimeSource, nodeRuntimeTimer } from './NodeRuntimeSource.js';

const node = {
  rssBytes: 100,
  heapUsedBytes: 80,
  externalBytes: 20,
  activeHandles: 2,
  eventLoopMaxMs: 0,
  eventLoopP99Ms: 0,
  gcCount: 0,
  gcDurationMs: 0,
};
afterEach(() => {
  vi.useRealTimers();
});
describe('native runtime sampling adapter', () => {
  it.each([
    'fake',
    'node',
  ] as const)('%s sampling source follows the lifecycle contract', (kind) => {
    const source: RuntimeSamplingSource =
      kind === 'node'
        ? new NodeRuntimeSource()
        : {
            start() {
              /* fake source has no resources */
            },
            stop() {
              /* fake source has no resources */
            },
            sample: () => node,
          };
    source.start();
    source.start();
    const value = source.sample();
    for (const field of Object.values(value))
      expect(Number.isFinite(field) && field >= 0).toBe(true);
    source.stop();
    source.stop();
  });
  it('Node timer unrefs and cancels its sole interval', () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const stop = nodeRuntimeTimer.schedule(20, callback);
    vi.advanceTimersByTime(45);
    expect(callback).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(45);
    expect(callback).toHaveBeenCalledTimes(2);
  });
});
