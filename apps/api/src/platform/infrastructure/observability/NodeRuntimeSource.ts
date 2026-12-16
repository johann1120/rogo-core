import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks';
import type {
  NodeRuntimeSample,
  RuntimeSamplingSource,
  RuntimeSamplingTimer,
} from '../../core/runtime-diagnostics/RuntimeDiagnostics.js';
// Native resources belong to this one source, never to metrics/readiness readers.
export class NodeRuntimeSource implements RuntimeSamplingSource {
  private readonly delay = monitorEventLoopDelay({ resolution: 10 });
  private readonly observer: PerformanceObserver;
  private gcCount = 0;
  private gcDurationMs = 0;
  private running = false;
  constructor() {
    this.observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        this.gcCount++;
        this.gcDurationMs += entry.duration;
      }
    });
  }
  start(): void {
    if (this.running) return;
    this.running = true;
    this.delay.enable();
    this.observer.observe({ entryTypes: ['gc'] });
  }
  sample(): NodeRuntimeSample {
    const memory = process.memoryUsage();
    const result = {
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      externalBytes: memory.external,
      activeHandles: process.getActiveResourcesInfo().length,
      eventLoopMaxMs: this.delay.max / 1e6,
      eventLoopP99Ms: this.delay.percentile(99) / 1e6,
      gcCount: this.gcCount,
      gcDurationMs: this.gcDurationMs,
    };
    this.delay.reset();
    this.gcCount = 0;
    this.gcDurationMs = 0;
    return result;
  }
  stop(): void {
    this.running = false;
    this.delay.disable();
    this.observer.disconnect();
  }
}
export const nodeRuntimeTimer: RuntimeSamplingTimer = {
  schedule(milliseconds, callback) {
    const timer = setInterval(callback, milliseconds);
    timer.unref();
    return () => {
      clearInterval(timer);
    };
  },
};
