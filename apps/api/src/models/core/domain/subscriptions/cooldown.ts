// How long a subscription sits out after a failure (_plans/subscription-fallback/design.md,
// D7). Pure: the gate hands in the run's class and the clock.
//
//   exhausted                       → until the plan's reset (60 min when unknown)
//   rate_limited                    → 2 min
//   unreachable / server_error / timeout → 5 min
//   auth                            → until the operator logs in again and
//                                     clears it (held a year)
//
// Anything else — a bad request, an unknown error, a cap — cools nothing: the
// next run would fail the same way on any plan.

import type { ErrorClass } from '../providers/errors.js';
import type { Cooldown, UsageSnapshot } from './subscription.js';

export const EXHAUSTED_UNKNOWN_RESET_MS = 60 * 60_000;
export const RATE_LIMITED_MS = 2 * 60_000;
export const UNAVAILABLE_MS = 5 * 60_000;
export const NEEDS_LOGIN_MS = 365 * 24 * 60 * 60_000;

export interface FailureForCooldown {
  readonly errorClass: ErrorClass;
  readonly resetsAt?: Date;
  readonly model?: string;
}

export function cooldownFor(failure: FailureForCooldown, now: Date): Cooldown | null {
  const at = now.getTime();
  switch (failure.errorClass) {
    case 'exhausted': {
      const reset = failure.resetsAt;
      return {
        until:
          reset !== undefined && reset.getTime() > at
            ? reset
            : new Date(at + EXHAUSTED_UNKNOWN_RESET_MS),
        reason: 'exhausted',
        model: failure.model ?? null,
      };
    }
    case 'rate_limited': {
      return { until: new Date(at + RATE_LIMITED_MS), reason: 'rate_limited', model: null };
    }
    case 'unreachable':
    case 'server_error':
    case 'timeout': {
      return { until: new Date(at + UNAVAILABLE_MS), reason: 'unavailable', model: null };
    }
    case 'auth': {
      return { until: new Date(at + NEEDS_LOGIN_MS), reason: 'needs_login', model: null };
    }
    case 'bad_request':
    case 'unknown': {
      return null;
    }
  }
}

// Paid usage beyond the plan is in use (Q12): counted as exhausted until the
// plan's window resets — the soonest reset of a window that is used up, else
// of the fullest window, else an hour. The run that saw it finishes.
export function overageCooldown(usage: UsageSnapshot, now: Date): Cooldown | null {
  if (usage.overage !== true) return null;
  const at = now.getTime();
  const future = usage.windows.filter(
    (w) => w.model === undefined && w.resetsAt !== null && w.resetsAt.getTime() > at,
  );
  const full = future.filter((w) => w.usedPercent >= 100);
  const pick =
    full.length > 0
      ? full.toSorted((a, b) => (a.resetsAt?.getTime() ?? 0) - (b.resetsAt?.getTime() ?? 0))[0]
      : future.toSorted((a, b) => b.usedPercent - a.usedPercent)[0];
  return {
    until: pick?.resetsAt ?? new Date(at + EXHAUSTED_UNKNOWN_RESET_MS),
    reason: 'exhausted',
    model: null,
  };
}
