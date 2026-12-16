// Scheduling mechanics only. Domain callbacks retain their leases, wake policy and data rules.
export interface SweepTimer {
  repeat(callback: () => void, milliseconds: number): () => void;
  later(callback: () => void, milliseconds: number): () => void;
}
export interface SweepObserver {
  execute<T>(
    name: string,
    work: () => Promise<T> | T,
    ids?: Record<string, string>,
  ): Promise<T | undefined>;
  skipped: (name: string) => void;
  overrun: (name: string, milliseconds: number, intervalMs: number) => void;
  timeout: (name: string, running: number) => void;
}
export interface SweepRegistration<T = void> {
  name: string;
  intervalMs: number;
  initial: boolean;
  overlap: 'allow' | 'skip' | 'coalesce';
  work(input: T, signal: AbortSignal): unknown;
  enabled?: boolean;
  shutdown: 'drain' | 'abort';
}
export interface SweepHandle<T = void> {
  run(input: T, ids?: Record<string, string>): Promise<void>;
  wake(key: string, delayMs: number, input: T, ids?: Record<string, string>): void;
  stop(): void;
  drain(timeoutMs?: number): Promise<{ running: number; timedOut: boolean }>;
  readonly stopped: boolean;
}
export class SweepRunner {
  private stopping = false;
  private readonly registrations = new Set<SweepHandle<unknown>>();
  constructor(
    private readonly timer: SweepTimer,
    private readonly observer: SweepObserver,
    private readonly now: () => number,
  ) {}

  register<T = void>(options: SweepRegistration<T>): SweepHandle<T> {
    let stopped = this.stopping;
    const active = new Set<Promise<void>>();
    const pending = new Map<string, () => void>();
    const cancellation = new AbortController();
    let coalesced: { input: T; ids?: Record<string, string> } | undefined;
    let cancelInterval: (() => void) | undefined;
    const run = (input: T, ids?: Record<string, string>): Promise<void> => {
      if (stopped || options.enabled === false) return Promise.resolve();
      if (options.overlap !== 'allow' && active.size > 0) {
        if (options.overlap === 'coalesce')
          coalesced = { input, ...(ids === undefined ? {} : { ids }) };
        this.observe(() => {
          this.observer.skipped(options.name);
        });
        return Promise.resolve();
      }
      const started = this.now();
      // The observer wraps the first invocation to establish its execution context. If
      // telemetry fails before invoking, fall back; if it fails after invoking, still
      // drain the same underlying work. Neither case can start the callback twice.
      let work: Promise<unknown> | undefined;
      const invoke = (): Promise<unknown> => {
        if (work === undefined) {
          try {
            work = Promise.resolve(options.work(input, cancellation.signal));
          } catch (error) {
            work = Promise.reject(error instanceof Error ? error : new Error(String(error)));
          }
        }
        return work;
      };
      const execute = async (): Promise<void> => {
        try {
          await this.observer.execute(options.name, invoke, ids);
        } catch {
          /* silent-catch-ok: a failed observer cannot suppress or detach business work. */
        }
        try {
          await invoke();
        } catch {
          /* silent-catch-ok: the execution observer reports callback failure; timer retries next tick. */
        }
      };
      let complete!: () => void;
      const promise = new Promise<void>((resolve) => {
        complete = resolve;
      });
      // Register before entering user code: a synchronous wake/stop from inside
      // the callback must already see this active pass.
      active.add(promise);
      void execute().then(() => {
        active.delete(promise);
        if (stopped && active.size === 0) this.registrations.delete(handle);
        if (!stopped && coalesced !== undefined) {
          const next = coalesced;
          coalesced = undefined;
          void run(next.input, next.ids);
        }
        const duration = Math.max(0, this.now() - started);
        if (options.intervalMs > 0 && duration > options.intervalMs)
          this.observe(() => {
            this.observer.overrun(options.name, duration, options.intervalMs);
          });
        complete();
      });
      return promise;
    };
    const handle: SweepHandle<T> = {
      run,
      wake: (key, delayMs, input, ids) => {
        if (stopped || options.enabled === false || pending.has(key)) return;
        pending.set(
          key,
          this.timer.later(() => {
            pending.delete(key);
            void run(input, ids);
          }, delayMs),
        );
      },
      stop: () => {
        stopped = true;
        coalesced = undefined;
        cancelInterval?.();
        for (const cancel of pending.values()) cancel();
        pending.clear();
        if (options.shutdown === 'abort') cancellation.abort();
        if (active.size === 0) this.registrations.delete(handle);
      },
      drain: async (timeoutMs = 5000) => {
        handle.stop();
        if (active.size === 0) return { running: 0, timedOut: false };
        let cancelDeadline: (() => void) | undefined;
        const deadline = new Promise<void>((resolve) => {
          cancelDeadline = this.timer.later(resolve, timeoutMs);
        });
        await Promise.race([Promise.allSettled(active), deadline]);
        cancelDeadline?.();
        const running = active.size;
        if (running > 0)
          this.observe(() => {
            this.observer.timeout(options.name, running);
          });
        else this.registrations.delete(handle);
        return { running, timedOut: running > 0 };
      },
      get stopped() {
        return stopped;
      },
    };
    if (!stopped) this.registrations.add(handle);
    if (!stopped && options.enabled !== false && options.intervalMs > 0)
      cancelInterval = this.timer.repeat(() => {
        void run(undefined as T);
      }, options.intervalMs);
    if (options.initial) void run(undefined as T);
    return handle;
  }

  private observe(effect: () => void): void {
    try {
      effect();
    } catch {
      /* silent-catch-ok: optional diagnostics must never change scheduling or drain outcomes. */
    }
  }

  async stop(timeoutMs = 5000): Promise<{ running: number; timedOut: boolean }> {
    this.stopping = true;
    const handles = [...this.registrations];
    // Refuse all future starts before waiting for any callback.
    for (const handle of handles) handle.stop();
    const results = await Promise.all(handles.map((handle) => handle.drain(timeoutMs)));
    const running = results.reduce((sum, result) => sum + result.running, 0);
    return { running, timedOut: running > 0 };
  }
}
