// Process-local execution slots only. Durable identity, quota and fencing stay with each
// domain's job owner. A late computation can never call its completion handler twice.
import { withTimeout } from '../../../shared/core/domain/timeout.js';

export interface BackgroundLimits {
  concurrency: number;
  perCustomer: number;
  runtimeMs: number;
}
export interface BackgroundRun {
  signal: AbortSignal;
  deadlineAt: number;
}
export type BackgroundResult<T> = { ok: true; value: T } | { ok: false; error: unknown };
interface ActiveRun {
  customerId: string;
  abort: AbortController;
  settled: Promise<void>;
}

export class BoundedJobRunner {
  private readonly active = new Map<string, ActiveRun>();
  private stopping = false;

  constructor(
    private readonly limits: BackgroundLimits,
    private readonly warn: (message: string, fields: Record<string, unknown>) => void,
    private readonly now: () => Date = () => new Date(),
  ) {
    for (const value of [limits.concurrency, limits.perCustomer, limits.runtimeMs])
      if (!Number.isSafeInteger(value) || value < 1)
        throw new RangeError('Background limits must be positive integers');
  }

  get room(): number {
    return this.stopping ? 0 : Math.max(0, this.limits.concurrency - this.active.size);
  }

  fullCustomers(): string[] {
    const counts = new Map<string, number>();
    for (const run of this.active.values())
      counts.set(run.customerId, (counts.get(run.customerId) ?? 0) + 1);
    return [...counts].flatMap(([customerId, count]) =>
      count >= this.limits.perCustomer ? [customerId] : [],
    );
  }

  canRun(id: string, customerId: string): boolean {
    return this.room > 0 && !this.active.has(id) && !this.fullCustomers().includes(customerId);
  }

  schedule<T>(
    id: string,
    customerId: string,
    work: (run: BackgroundRun) => Promise<T>,
    complete: (result: BackgroundResult<T>) => Promise<void>,
  ): boolean {
    if (!this.canRun(id, customerId)) return false;
    const abort = new AbortController();
    const deadlineAt = this.now().getTime() + this.limits.runtimeMs;
    const computation = Promise.resolve().then(() => work({ signal: abort.signal, deadlineAt }));
    const bounded = withTimeout(computation, this.limits.runtimeMs, {
      signal: abort.signal,
      onTimeout: () => {
        abort.abort(new Error('Background execution ended'));
      },
    });
    const settled = bounded
      .then(
        (value) => complete({ ok: true, value }),
        (error: unknown) => complete({ ok: false, error }),
      )
      .catch(() => {
        // Domain failures are classified by their completion handler. A failed durable write
        // recovers through claim expiry; no document/model bytes enter this operational line.
        this.warn('dispatch.background.completion_failed', { id, customerId });
      })
      .finally(() => {
        this.active.delete(id);
      });
    this.active.set(id, { customerId, abort, settled });
    return true;
  }

  async drain(timeoutMs = 5000): Promise<void> {
    this.stopping = true;
    for (const run of this.active.values()) run.abort.abort(new Error('Worker stopping'));
    await withTimeout(
      Promise.all([...this.active.values()].map((run) => run.settled)),
      timeoutMs,
    ).catch(() => {
      this.warn('dispatch.background.drain_timeout', { active: this.active.size });
    });
  }
}
