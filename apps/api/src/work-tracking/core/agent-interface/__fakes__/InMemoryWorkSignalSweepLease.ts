// The work signal sweep's lease in memory: one holder until its lease lapses or it gives it back,
// as `PrismaWorkSignalSweepLease` keeps it.

import type { WorkSignalSweepLease } from '../signals.js';

export class InMemoryWorkSignalSweepLease implements WorkSignalSweepLease {
  private held: { holder: string; until: number } | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  take(holder: string, ttlMs: number): Promise<boolean> {
    const now = this.now();
    if (this.held !== null && this.held.until >= now && this.held.holder !== holder) {
      return Promise.resolve(false);
    }
    this.held = { holder, until: now + ttlMs };
    return Promise.resolve(true);
  }

  release(holder: string): Promise<void> {
    if (this.held?.holder === holder) this.held = null;
    return Promise.resolve();
  }
}
