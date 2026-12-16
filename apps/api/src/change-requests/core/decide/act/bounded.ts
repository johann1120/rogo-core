// A read an act point makes, bounded (_plans/jev/jev-pilots-implementation.md 7.1–7.3): the work,
// or `ActTimeout` once `ms` have passed, whichever comes first (a negative `ms` is 0). The work's
// own late settling is swallowed, so a hanging port never leaves an unhandled rejection behind.
// `withTimeout` is the wait (shared/core/domain/timeout.ts); `act/still-open.ts` tells
// `ActTimeout` apart from other failures.

import { getLogger } from '../../../../logger.js';
import { withTimeout } from '../../../../shared/core/domain/timeout.js';

export class ActTimeout extends Error {
  constructor() {
    super('decide act: timed out');
    this.name = 'ActTimeout';
  }
}

export function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  return withTimeout(work, ms, {
    makeError: () => new ActTimeout(),
    // Abandoned on purpose once the bound passed: its late failure said at debug. Before the
    // bound, the failure is the caller's.
    onLateRejection: (error) => {
      getLogger().debug({ err: error }, 'decide.act.abandoned_rejected');
    },
  });
}
