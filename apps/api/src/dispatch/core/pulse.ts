// What the Dispatcher's own passes leave behind in this process, for the system status
// (_plans/dispatcher-keeps-work-moving.md 6.3, 6.5): the sweep loop's heartbeat — when it started,
// its interval, its last successful and last failed pass — and, per customer, what holds every
// start and since when.
//
// In memory, per process, like the invariant monitor's last sweep (`workflowTaskSweep.ts`). One
// process runs the loop and serves the status: the api (`index.ts` starts the loop,
// `wireApiPorts` constructs the Dispatcher and registers the checks that read this). A restart
// starts it empty: the heartbeat's startup grace runs from the loop's start, and a held reason's
// "since" from the first pass of the new process that sees it.
//
// The sweep's health is kept apart from the per-customer evaluations: a pass that completes is a
// successful pass even when one customer's evaluation failed (that one logs
// `dispatch.sweep.customer_failed`), and the held record says nothing about the sweep.

import { errorMessage } from '@rogo/api-schemas/primitives';

import type { Held } from './rules/next.js';
import type { Stall } from './stall.js';

/** The sweep loop as this process runs it. */
export interface SweepBeat {
  readonly startedAt: Date;
  // `dispatcher.sweepMs`; 0 when no sweep runs (the loop creates no timer).
  readonly sweepMs: number;
  readonly lastPassAt: Date | null;
  readonly lastFailure: { readonly at: Date; readonly error: string } | null;
}

/** One customer's start held by the Dispatcher, since its first pass that saw this reason. */
export interface HeldEntry {
  readonly customerId: string;
  readonly held: Held;
  readonly since: Date;
  readonly seenAt: Date;
}

/** A customer's stall (5.4), since the first pass that saw it. */
export interface StallEntry {
  readonly stall: Stall;
  readonly since: Date;
}

export class DispatchPulse {
  private beat: SweepBeat | null = null;
  private readonly heldBy = new Map<string, HeldEntry>();
  private readonly stalled = new Map<string, StallEntry>();

  loopStarted(sweepMs: number, at: Date): void {
    this.beat = { startedAt: at, sweepMs, lastPassAt: null, lastFailure: null };
  }

  passSucceeded(at: Date): void {
    if (this.beat !== null) this.beat = { ...this.beat, lastPassAt: at };
  }

  passFailed(at: Date, error: unknown): void {
    if (this.beat !== null)
      this.beat = { ...this.beat, lastFailure: { at, error: errorMessage(error) } };
  }

  /** Null when no loop runs in this process. */
  sweep(): SweepBeat | null {
    return this.beat;
  }

  // Each evaluation's `held`: the same reason keeps its `since`, another starts it anew, none
  // clears it.
  recordHeld(customerId: string, held: Held | null, at: Date): void {
    if (held === null) {
      this.heldBy.delete(customerId);
      return;
    }
    const before = this.heldBy.get(customerId);
    const since = before?.held === held ? before.since : at;
    this.heldBy.set(customerId, { customerId, held, since, seenAt: at });
  }

  held(): HeldEntry[] {
    return [...this.heldBy.values()];
  }

  // Each evaluation's stall (5.4): the same root and action keep their `since`; none clears it.
  // True when this one is new (another root, or another action): what a notification is sent for.
  recordStall(customerId: string, stall: Stall | null, at: Date): boolean {
    if (stall === null) {
      this.stalled.delete(customerId);
      return false;
    }
    const before = this.stalled.get(customerId);
    const same =
      before?.stall.changeRequestId === stall.changeRequestId &&
      before.stall.action === stall.action;
    this.stalled.set(customerId, { stall, since: same ? before.since : at });
    return !same;
  }

  stalls(): StallEntry[] {
    return [...this.stalled.values()];
  }
}

const pulse = new DispatchPulse();

export function getDispatchPulse(): DispatchPulse {
  return pulse;
}
