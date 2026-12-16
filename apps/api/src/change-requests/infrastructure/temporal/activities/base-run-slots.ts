// How many base runs one worker runs at once (`review-and-ship.verification.baseRunConcurrency`,
// _plans/early-lint-and-lint-limits.md Notes): a cold lint gives each eslint group an 8 GB heap, so
// several change requests starting together must not lint at the same time. A slot is this
// process's. A run waits for one — woken when one is released, or every `pollMs` — and stops
// waiting when it is told to give up (its change request's plan started) or is cancelled.

export interface SlotWait {
  // The slots this worker allows now (the live setting, read when the run starts).
  limit: number;
  signal?: AbortSignal;
  // Asked while waiting, every `pollMs`: true gives the slot up before it was had.
  givesUp?: () => Promise<boolean>;
  pollMs?: number;
}

export class BaseRunSlots {
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  /** A release for the slot taken, or null when the run gave up waiting for one. */
  async acquire(wait: SlotWait): Promise<(() => void) | null> {
    const pollMs = wait.pollMs ?? 5000;
    for (;;) {
      wait.signal?.throwIfAborted();
      if (this.active < Math.max(1, wait.limit)) {
        this.active += 1;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          this.active -= 1;
          this.waiting.shift()?.();
        };
      }
      if (wait.givesUp !== undefined && (await wait.givesUp())) return null;
      await this.nextTurn(pollMs, wait.signal);
    }
  }

  // Waits until a slot is released, or `pollMs` passes, or the wait is cancelled.
  private nextTurn(pollMs: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const timers: ReturnType<typeof setTimeout>[] = [];
      const wake = (): void => {
        for (const timer of timers) clearTimeout(timer);
        signal?.removeEventListener('abort', wake);
        const index = this.waiting.indexOf(wake);
        if (index !== -1) this.waiting.splice(index, 1);
        resolve();
      };
      this.waiting.push(wake);
      const timer = setTimeout(wake, pollMs);
      timer.unref();
      timers.push(timer);
      signal?.addEventListener('abort', wake, { once: true });
    });
  }
}

// The worker's own slots.
export const BASE_RUN_SLOTS = new BaseRunSlots();
