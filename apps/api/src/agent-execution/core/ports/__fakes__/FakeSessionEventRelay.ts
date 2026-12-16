// In-memory `ISessionEventRelay` (04-join-any-session, "Missing test ability"): what was
// published, in order, delivered to every subscriber at once. `failNext` makes the next publish
// reject, as a dropped Redis connection would.

import type { ISessionEventRelay } from '../SessionEventRelay.port.js';
import type { SessionEvent } from '../session-tools.js';

export class FakeSessionEventRelay implements ISessionEventRelay {
  readonly published: SessionEvent[] = [];
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private failures = 0;

  failNext(count = 1): void {
    this.failures += count;
  }

  publish(event: SessionEvent): Promise<void> {
    if (this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(new Error('relay down'));
    }
    this.published.push(event);
    for (const listener of this.listeners) listener(event);
    return Promise.resolve();
  }

  subscribe(listener: (event: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
