import { RUNTIME_STALL_THRESHOLD_MS } from './defaults.js';
import {
  processRuntimeOperations,
  type RuntimeOperationInterval,
  type RuntimeOperations,
} from './operations.js';
import { DiagnosticSample, type DiagnosticSnapshot } from './snapshots.js';
export interface NodeRuntimeSample {
  readonly rssBytes: number;
  readonly heapUsedBytes: number;
  readonly externalBytes: number;
  readonly activeHandles: number;
  readonly eventLoopMaxMs: number;
  readonly eventLoopP99Ms: number;
  readonly gcCount: number;
  readonly gcDurationMs: number;
}
export interface RuntimeSamplingSource {
  start(): void;
  sample(): NodeRuntimeSample;
  stop(): void;
}
export interface RuntimeSamplingTimer {
  schedule(milliseconds: number, callback: () => void): () => void;
}
export interface RuntimeSample {
  readonly processName: string;
  readonly windowStartedAt: number;
  readonly windowEndedAt: number;
  readonly node: NodeRuntimeSample;
  readonly overlappingOperations: readonly RuntimeOperationInterval[];
  readonly droppedOperationIntervals: number;
}
export interface RuntimeDiagnosticsOptions {
  readonly processName: string;
  readonly source: RuntimeSamplingSource;
  readonly timer: RuntimeSamplingTimer;
  readonly clock?: () => number;
  readonly operations?: RuntimeOperations;
  readonly intervalMs?: number;
  readonly staleAfterMs?: number;
  readonly stallThresholdMs?: number;
  readonly onSample?: (snapshot: DiagnosticSnapshot<RuntimeSample>, stalled: boolean) => void;
}
export class RuntimeDiagnostics {
  private readonly clock: () => number;
  private readonly latest: DiagnosticSample<RuntimeSample>;
  private readonly operations: RuntimeOperations;
  private cancel: (() => void) | undefined;
  private started = false;
  private stopped = false;
  private windowStartedAt: number;
  constructor(private readonly options: RuntimeDiagnosticsOptions) {
    this.clock = options.clock ?? Date.now;
    this.latest = new DiagnosticSample(this.clock, options.staleAfterMs ?? 15_000);
    this.operations = options.operations ?? processRuntimeOperations;
    this.windowStartedAt = this.clock();
    if (!Number.isFinite(options.intervalMs ?? 5000) || (options.intervalMs ?? 5000) <= 0)
      throw new RangeError('Runtime sampling interval must be positive');
  }
  start(): void {
    if (this.started || this.stopped) return;
    this.started = true;
    this.windowStartedAt = this.clock();
    try {
      this.options.source.start();
      this.sample();
      this.cancel = this.options.timer.schedule(this.options.intervalMs ?? 5000, () => {
        this.sample();
      });
    } catch {
      // silent-catch-ok: unavailable diagnostics must not fail process startup.
      this.latest.fail();
    }
  }
  sample(): void {
    if (this.stopped) return;
    const endedAt = this.clock();
    try {
      const node = Object.freeze({ ...this.options.source.sample() });
      this.latest.update(
        Object.freeze({
          processName: this.options.processName,
          windowStartedAt: this.windowStartedAt,
          windowEndedAt: endedAt,
          node,
          overlappingOperations: this.operations.readIntervals(this.windowStartedAt, endedAt),
          droppedOperationIntervals: this.operations.droppedIntervals(),
        }),
      );
    } catch {
      // silent-catch-ok: the last sample remains explicitly unavailable.
      this.latest.fail();
    }
    this.windowStartedAt = endedAt;
    try {
      const snapshot = this.read();
      this.options.onSample?.(
        snapshot,
        (snapshot.value?.node.eventLoopMaxMs ?? 0) >=
          (this.options.stallThresholdMs ?? RUNTIME_STALL_THRESHOLD_MS),
      );
    } catch {
      // silent-catch-ok: a failing telemetry sink cannot alter application work.
    }
  }
  read(): DiagnosticSnapshot<RuntimeSample> {
    return this.latest.read();
  }
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.latest.disable();
    try {
      this.cancel?.();
      this.options.source.stop();
    } catch {
      /* silent-catch-ok: shutdown continues if telemetry teardown fails. */
    }
  }
}
