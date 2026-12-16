// Runtime diagnostics owns observations. Publishers never retain arguments or bodies.
export type RuntimeOperationKind = 'git' | 'sweep' | 'request' | 'stage' | 'process';
export type RuntimeOperationState = 'completed' | 'failed' | 'cancelled' | 'rejected';
export interface RuntimeOperationObservation {
  readonly id: string;
  readonly kind: RuntimeOperationKind;
  readonly operation: string;
  readonly state: RuntimeOperationState;
  readonly queuedMs: number;
  readonly runMs: number;
  readonly processes: number;
  readonly spawnMs: number | null;
  readonly correlationId?: string | undefined;
  readonly sweepRunId?: string | undefined;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly counts?: Readonly<Record<string, number>>;
}
export interface RuntimeOperationObserver {
  record(observation: RuntimeOperationObservation): void;
  track?(input: RuntimeOperationStart): () => void;
}
export interface RuntimeOperationInterval {
  readonly id: string;
  readonly kind: RuntimeOperationKind;
  readonly operation: string;
  readonly correlationId?: string | undefined;
  readonly sweepRunId?: string | undefined;
  readonly startedAt: number;
  readonly endedAt: number | null;
}
export interface RuntimeOperationStart {
  readonly id: string;
  readonly kind: RuntimeOperationKind;
  readonly operation: string;
  readonly correlationId?: string | undefined;
  readonly sweepRunId?: string | undefined;
  readonly counts?: Readonly<Record<string, number>>;
}
export interface RuntimeSweepSummary {
  operations: number;
  processes: number;
  spawnMs: number | null;
  queuedMs: number;
  runMs: number;
  complete: boolean;
}
export class RuntimeOperations implements RuntimeOperationObserver {
  private readonly observations: RuntimeOperationObservation[] = [];
  private readonly active = new Map<string, RuntimeOperationInterval>();
  private readonly sweeps = new Map<string, RuntimeSweepSummary>();
  private dropped = 0;
  private sequence = 0;
  constructor(
    private readonly capacity = 256,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isSafeInteger(capacity) || capacity < 1)
      throw new RangeError('Operation observation capacity must be positive');
  }
  track(input: RuntimeOperationStart): () => void {
    const startedAt = this.now();
    if (this.active.size >= this.capacity) {
      const first = this.active.keys().next().value;
      if (first !== undefined) this.active.delete(first);
      this.dropped++;
    }
    const key = String(++this.sequence);
    this.active.set(key, Object.freeze({ ...boundedStart(input), startedAt, endedAt: null }));
    return () => {
      this.active.delete(key);
    };
  }
  begin(input: RuntimeOperationStart): (state?: RuntimeOperationState) => void {
    const startedAt = this.now();
    const bounded = boundedStart(input);
    const stopTracking = this.track(bounded);
    if (bounded.kind === 'sweep' && bounded.sweepRunId) this.sweepSummary(bounded.sweepRunId, true);
    let ended = false;
    return (state = 'completed') => {
      if (ended) return;
      ended = true;
      stopTracking();
      const endedAt = this.now();
      this.record({
        ...bounded,
        state,
        startedAt,
        endedAt,
        queuedMs: 0,
        runMs: Math.max(0, endedAt - startedAt),
        processes: 0,
        spawnMs: 0,
      });
    };
  }
  record(observation: RuntimeOperationObservation): void {
    if (observation.sweepRunId && (observation.kind === 'git' || observation.kind === 'process')) {
      const summary = this.sweepSummary(observation.sweepRunId);
      summary.operations++;
      summary.processes += observation.processes;
      summary.spawnMs =
        summary.spawnMs === null || observation.spawnMs === null
          ? null
          : summary.spawnMs + observation.spawnMs;
      summary.queuedMs += observation.queuedMs;
      summary.runMs += observation.runMs;
    }
    const endedAt = observation.endedAt ?? this.now();
    const startedAt = observation.startedAt ?? endedAt - observation.runMs - observation.queuedMs;
    this.observations.push(
      Object.freeze({
        ...observation,
        ...boundedStart(observation),
        startedAt,
        endedAt,
        ...(observation.counts ? { counts: boundedCounts(observation.counts) } : {}),
      }),
    );
    if (this.observations.length > this.capacity) {
      this.observations.shift();
      this.dropped++;
    }
  }
  read(): readonly RuntimeOperationObservation[] {
    return [...this.observations];
  }
  readIntervals(since: number, until: number): readonly RuntimeOperationInterval[] {
    return Object.freeze(
      [
        ...this.active.values(),
        ...this.observations.map((o) => ({
          id: o.id,
          kind: o.kind,
          operation: o.operation,
          correlationId: o.correlationId,
          sweepRunId: o.sweepRunId,
          startedAt: o.startedAt ?? 0,
          endedAt: o.endedAt ?? null,
        })),
      ]
        .filter((o) => o.startedAt <= until && (o.endedAt === null || o.endedAt >= since))
        .slice(-this.capacity)
        .map((entry) => Object.freeze(entry)),
    );
  }
  summarizeSweep(sweepRunId: string): Readonly<RuntimeSweepSummary> {
    const summary = this.sweeps.get(sweepRunId.slice(0, 160));
    return Object.freeze(
      summary
        ? { ...summary }
        : {
            operations: 0,
            processes: 0,
            spawnMs: null,
            queuedMs: 0,
            runMs: 0,
            complete: false,
          },
    );
  }
  private sweepSummary(sweepRunId: string, complete = false): RuntimeSweepSummary {
    let summary = this.sweeps.get(sweepRunId.slice(0, 160));
    if (summary) return summary;
    if (this.sweeps.size >= this.capacity) {
      const first = this.sweeps.keys().next().value;
      if (first !== undefined) this.sweeps.delete(first);
    }
    summary = { operations: 0, processes: 0, spawnMs: 0, queuedMs: 0, runMs: 0, complete };
    this.sweeps.set(sweepRunId.slice(0, 160), summary);
    return summary;
  }
  droppedIntervals(): number {
    return this.dropped + Math.max(0, this.active.size + this.observations.length - this.capacity);
  }
}
export const processRuntimeOperations = new RuntimeOperations();
let sequence = 0;
interface RuntimeOperationExecution {
  correlationId?: () => string | undefined;
  sweepRunId?: () => string | undefined;
  run?<T>(operation: string, callback: () => Promise<T>): Promise<T>;
  processName?: string;
}
let execution: RuntimeOperationExecution = {};
export function configureRuntimeOperationExecution(hooks: RuntimeOperationExecution): void {
  execution = hooks;
}
function boundedCounts(counts: Readonly<Record<string, number>>): Readonly<Record<string, number>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(counts)
        .slice(0, 16)
        .filter(([key, value]) => /^[a-zA-Z]\w{0,47}$/.test(key) && Number.isFinite(value)),
    ),
  );
}
function boundedStart(input: RuntimeOperationStart): RuntimeOperationStart {
  return {
    id: input.id.slice(0, 160),
    kind: input.kind,
    operation: input.operation.replaceAll(/[^a-zA-Z0-9_.:/-]/g, '_').slice(0, 80),
    ...(input.correlationId ? { correlationId: input.correlationId.slice(0, 160) } : {}),
    ...(input.sweepRunId ? { sweepRunId: input.sweepRunId.slice(0, 160) } : {}),
    ...(input.counts ? { counts: boundedCounts(input.counts) } : {}),
  };
}
export async function observeRuntimeOperation<T>(
  operation: string,
  callback: () => Promise<T>,
  counts?: Readonly<Record<string, number>>,
): Promise<T> {
  let correlationId: string | undefined;
  let sweepRunId: string | undefined;
  try {
    correlationId = execution.correlationId?.();
    sweepRunId = execution.sweepRunId?.();
  } catch {
    /* silent-catch-ok: a telemetry context is optional. */
  }
  const end = processRuntimeOperations.begin({
    id: `${execution.processName ?? 'process'}:stage-${String(++sequence)}`,
    kind: 'stage',
    operation,
    ...(correlationId ? { correlationId } : {}),
    ...(sweepRunId ? { sweepRunId } : {}),
    ...(counts ? { counts } : {}),
  });
  let actual: Promise<T> | undefined;
  const invokeOnce = (): Promise<T> => (actual ??= Promise.resolve().then(callback));
  if (execution.run) {
    try {
      await execution.run(operation, invokeOnce);
    } catch {
      /* silent-catch-ok: work below retains its own result if tracing failed. */
    }
  }
  try {
    const result = await invokeOnce();
    end();
    return result;
  } catch (error) {
    end('failed');
    throw error;
  }
}

export function runtimeOperationContext(): { correlationId?: string; sweepRunId?: string } {
  try {
    const correlationId = execution.correlationId?.();
    const sweepRunId = execution.sweepRunId?.();
    return { ...(correlationId ? { correlationId } : {}), ...(sweepRunId ? { sweepRunId } : {}) };
  } catch {
    /* silent-catch-ok: a telemetry context is optional. */ return {};
  }
}
