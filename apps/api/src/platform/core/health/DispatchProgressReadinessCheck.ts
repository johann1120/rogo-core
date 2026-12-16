// "Does held work move?" (_plans/dispatcher-keeps-work-moving.md 5.4): fails per customer whose
// work waits on the Dispatcher while nothing of it runs and neither `next_to_run` nor `unblock_cr`
// can act — naming the one action a person must take, on which change request, and since when.
// Read from the Dispatcher's own record in this process (`dispatch/core/pulse.ts`), as the
// heartbeat and the held check are.
//
// NON-BLOCKING: a stall holds that customer's waiting work, never anyone else's, and running work
// goes on.

import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';

// A customer's stall as the Dispatcher's record keeps it (`dispatch/core/pulse.ts`'s
// `StallEntry`), read structurally: platform does not import dispatch.
export interface StallEntry {
  readonly stall: {
    readonly customerId: string;
    readonly display: string;
    readonly action: string;
  };
  readonly since: Date;
}

export interface DispatchProgressDeps {
  readonly stalls: () => readonly StallEntry[];
  // The customer's name; null when it cannot be read (the id is shown).
  readonly customerName: (customerId: string) => Promise<string | null>;
}

export class DispatchProgressReadinessCheck implements IReadinessCheck {
  readonly id = 'dispatch.progress';
  readonly title = 'Work held by the Dispatcher can move';
  readonly blocking = false;

  constructor(private readonly deps: DispatchProgressDeps) {}

  async run(): Promise<ReadinessOutcome> {
    const stalls = this.deps.stalls();
    if (stalls.length === 0) return { passed: true, detail: 'no stall' };
    const lines = await Promise.all(
      stalls.map(async ({ stall, since }) => {
        // silent-catch-ok: a name that cannot be read shows the customer's id instead.
        const name = await this.deps.customerName(stall.customerId).catch(() => null);
        return `${name ?? stall.customerId}: nothing runs and nothing can move it since ${since.toISOString()} — ${stall.display}: ${stall.action}`;
      }),
    );
    return {
      passed: false,
      detail: lines.toSorted((a, b) => a.localeCompare(b)).join('; '),
      fix: { label: 'In flight', href: '/in-flight' },
    };
  }
}
