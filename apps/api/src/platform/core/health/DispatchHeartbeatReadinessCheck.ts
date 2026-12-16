import { formatDuration } from '@rogo/api-schemas/primitives';

import { HEARTBEAT_STALE_INTERVALS } from '../domain/settings/dispatcher.js';
import type { ReadinessOutcome } from '../domain/system-status.js';
import type { IReadinessCheck } from '../ports/ReadinessCheck.port.js';

// "Is the Dispatcher's sweep still passing?" (_plans/dispatcher-keeps-work-moving.md 6.3).
//
// A failed pass is only `dispatch.sweep.failed` at warn; this check reads the sweep loop's own
// heartbeat (`dispatch/core/pulse.ts`) and fails when its last successful pass is older than a
// few sweep intervals — measured from the loop's start until the first pass, which is the startup
// grace. `dispatcher.sweepMs=0` creates no timer (`loop.ts`): that reads as disabled, never stale.
// It reads the sweep of THIS process; the api runs the loop and serves the status. With no loop
// here there is nothing to read, and it says so without failing.
//
// The sweep's health only: one customer's failed evaluation inside a completed pass is
// `dispatch.sweep.customer_failed`, not a stale heartbeat. NON-BLOCKING: a stalled Dispatcher
// starts and resumes nothing, and running work goes on.

/** The sweep loop as this process runs it (`DispatchPulse.sweep()`). */
export interface DispatchSweepBeat {
  readonly startedAt: Date;
  readonly sweepMs: number;
  readonly lastPassAt: Date | null;
  readonly lastFailure: { readonly at: Date; readonly error: string } | null;
}

export interface DispatchHeartbeatDeps {
  readonly beat: () => DispatchSweepBeat | null;
  readonly now?: () => number;
  // `dispatcher.heartbeat.staleIntervals`: read at each check.
  readonly staleIntervals?: () => Promise<number>;
}

// A last pass older than this many intervals (`dispatcher.heartbeat.staleIntervals`, the default
// here): the sweep stopped, hangs or fails every time.
export const DISPATCH_LATE_AFTER_INTERVALS = HEARTBEAT_STALE_INTERVALS.default;

function age(ms: number): string {
  return formatDuration(Math.max(0, ms), { style: 'secondsThenMinutes' });
}

export class DispatchHeartbeatReadinessCheck implements IReadinessCheck {
  readonly id = 'dispatch.heartbeat';
  readonly title = 'The Dispatcher’s sweep passes';
  readonly blocking = false;

  constructor(private readonly deps: DispatchHeartbeatDeps) {}

  async run(): Promise<ReadinessOutcome> {
    const intervals = (await this.deps.staleIntervals?.()) ?? DISPATCH_LATE_AFTER_INTERVALS;
    return this.outcome(intervals);
  }

  private outcome(intervals: number): ReadinessOutcome {
    const beat = this.deps.beat();
    if (beat === null) {
      return {
        passed: true,
        detail: 'The Dispatcher’s sweep does not run in this process.',
      };
    }
    if (beat.sweepMs <= 0) {
      return {
        passed: true,
        detail:
          'The Dispatcher’s sweep is disabled (dispatcher.sweepMs is 0): it evaluates only when a change of work wakes it, and what no event announces waits for the next one.',
      };
    }
    const now = this.deps.now?.() ?? Date.now();
    const every = age(beat.sweepMs);
    const failure =
      beat.lastFailure === null ||
      (beat.lastPassAt !== null && beat.lastFailure.at <= beat.lastPassAt)
        ? ''
        : ` Its last pass failed ${age(now - beat.lastFailure.at.getTime())} ago: ${beat.lastFailure.error} (dispatch.sweep.failed in the api's log).`;
    const lateAfter = intervals * beat.sweepMs;
    if (beat.lastPassAt === null) {
      const sinceStart = now - beat.startedAt.getTime();
      if (sinceStart > lateAfter) {
        return {
          passed: false,
          detail: `The Dispatcher has had no successful pass since its sweep started ${age(sinceStart)} ago (it sweeps every ${every}): it starts, pauses and resumes nothing on its own.${failure}`,
        };
      }
      return {
        passed: true,
        detail: `No pass yet: the sweep started ${age(sinceStart)} ago and sweeps every ${every}.${failure}`,
      };
    }
    const sincePass = now - beat.lastPassAt.getTime();
    if (sincePass > lateAfter) {
      return {
        passed: false,
        detail: `The Dispatcher’s last successful pass was ${age(sincePass)} ago (it sweeps every ${every}): it starts, pauses and resumes nothing on its own.${failure}`,
      };
    }
    return {
      passed: true,
      detail: `The last pass ${age(sincePass)} ago completed; it sweeps every ${every}.${failure}`,
    };
  }
}
