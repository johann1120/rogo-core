import type { ISweepLeases } from '../SweepLeases.port.js';

export class FakeSweepLeases implements ISweepLeases {
  private readonly rows = new Map<string, { holder: string; until: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  acquire(key: string, holder: string, ttlMs: number): Promise<boolean> {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0)
      return Promise.reject(new RangeError('Sweep lease TTL must be positive and finite'));
    const current = this.rows.get(key);
    if (current !== undefined && current.holder !== holder && current.until >= this.now())
      return Promise.resolve(false);
    this.rows.set(key, { holder, until: this.now() + ttlMs });
    return Promise.resolve(true);
  }

  release(key: string, holder: string): Promise<void> {
    const current = this.rows.get(key);
    if (current?.holder === holder) this.rows.set(key, { holder, until: 0 });
    return Promise.resolve();
  }
}
