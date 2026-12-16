// Work-signal sweep coordination stays behind its domain port. The injected shared lease
// helper also holds the legacy work_tracking.leases row during the expansion release.

import type { ISweepLeases } from '../../../../../shared/core/ports/SweepLeases.port.js';

import type { WorkSignalSweepLease } from '../../../../core/agent-interface/signals.js';

const DEFAULT_KEY = 'work_signal_sweep';

export class PrismaWorkSignalSweepLease implements WorkSignalSweepLease {
  private readonly key: string;

  // `key`: a test takes its own, so the e2e api's sweep never holds it.
  constructor(
    private readonly leases: ISweepLeases,
    options: { key?: string } = {},
  ) {
    this.key = options.key ?? DEFAULT_KEY;
  }

  take(holder: string, ttlMs: number): Promise<boolean> {
    return this.leases.acquire(`work_tracking.leases:${this.key}`, holder, ttlMs);
  }

  release(holder: string): Promise<void> {
    return this.leases.release(`work_tracking.leases:${this.key}`, holder);
  }
}
