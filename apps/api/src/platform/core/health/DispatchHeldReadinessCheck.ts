import { formatDuration } from '@rogo/api-schemas/primitives';

import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';

// "Is anything holding every start of the Dispatcher?" (_plans/dispatcher-keeps-work-moving.md
// 6.5). `switched_off`, `no_new_work` and `hourly_cap` were in each pass's `dispatch.evaluated`
// line and the report's `held`, never on the banner. This check reads the Dispatcher's own record
// of each evaluation's `held` (`dispatch/core/pulse.ts`, in the api that evaluates and serves the
// status) and fails, naming per customer which one holds and since when — since the first pass of
// this process that saw that reason; another reason starts it anew, a pass with none clears it.
// NON-BLOCKING: a held Dispatcher starts nothing new, and running work goes on.

export type DispatchHeldReason = 'switched_off' | 'no_new_work' | 'hourly_cap';

/** One customer's starts held (`DispatchPulse.held()`). */
export interface DispatchHeldEntry {
  readonly customerId: string;
  readonly held: DispatchHeldReason;
  readonly since: Date;
}

export interface DispatchHeldDeps {
  readonly held: () => readonly DispatchHeldEntry[];
  // The customer's name for the line; null or a failure: its id.
  readonly customerName?: (customerId: string) => Promise<string | null>;
  readonly now?: () => number;
}

const REASONS: Readonly<Record<DispatchHeldReason, string>> = {
  switched_off: 'switched off (dispatcher.acts is off): it starts, pauses and resumes nothing',
  no_new_work: 'the system status lets no new work start: it starts nothing',
  hourly_cap: 'it has made its most starts for this hour (DISPATCH_MAX_STARTS_PER_HOUR)',
};

function age(ms: number): string {
  return formatDuration(Math.max(0, ms), { style: 'secondsThenMinutes' });
}

export class DispatchHeldReadinessCheck implements IReadinessCheck {
  readonly id = 'dispatch.held';
  readonly title = 'Nothing holds every start of the Dispatcher';
  readonly blocking = false;

  constructor(private readonly deps: DispatchHeldDeps) {}

  async run(): Promise<ReadinessOutcome> {
    const held = this.deps.held().toSorted((a, b) => a.since.getTime() - b.since.getTime());
    if (held.length === 0) {
      return { passed: true };
    }
    const now = this.deps.now?.() ?? Date.now();
    const lines = await Promise.all(
      held.map(async (entry) => {
        const name = await this.nameOf(entry.customerId);
        return `${name}: ${entry.held} since ${entry.since.toISOString()} (${age(now - entry.since.getTime())}) — ${REASONS[entry.held]}`;
      }),
    );
    return {
      passed: false,
      detail: `The Dispatcher holds every start for ${String(held.length)} customer(s): ${lines.join('; ')}.`,
    };
  }

  private async nameOf(customerId: string): Promise<string> {
    try {
      return (await this.deps.customerName?.(customerId)) ?? customerId;
    } catch {
      // silent-catch-ok: the name only dresses the line; its id says the same.
      return customerId;
    }
  }
}
