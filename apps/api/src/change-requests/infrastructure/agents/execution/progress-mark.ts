// Moves `activity_records.last_progress_at` while a headless step works
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a "Progress is
// recorded").
//
// Nothing in the database moved while a headless run worked: its turns, its
// model requests and its session's cost are written when the run ends, and the
// Temporal heartbeat moves every 2 s whatever the model does, so it proves the
// worker is alive, not that the model is doing anything. This is the column
// that tells a quiet step from a busy one.
//
// Called in one place: the model agent's `onProgress`, the callback every
// headless runner fires on each assistant message and tool call — the ACP
// runner (dsh) included, and a structured contract's draft write is a tool
// call. It changes no behaviour:
//   - at most one write per record every 30 s; the first event always writes
//   - fire and forget: a failed write is logged and never fails the step
//   - no fanout: it does not bump the CR's revision, so no `cr.changed`. The
//     in-flight page sees it on its minute re-read.

import { getLogger } from '../../../../logger.js';
import type { ICrAttempts } from '../../../core/ports/CrStore.port.js';

export const PROGRESS_MARK_INTERVAL_MS = 30_000;

// One mark per run: call it on every progress event of that run.
export type ProgressMark = () => void;

export interface ProgressMarks {
  forRecord(activityRecordId: string): ProgressMark;
}

function markNothing(): void {
  // No record to move.
}

// A run that has no record to mark (outside the executor: tests, scripts).
export const NO_PROGRESS_MARKS: ProgressMarks = {
  forRecord: () => markNothing,
};

// Through the CR store's attempts (one-cr-store 10.1): `updateWhile`, the record still running.
export class CrStoreProgressMarks implements ProgressMarks {
  constructor(
    private readonly attempts: () => Pick<ICrAttempts, 'updateWhile'>,
    private readonly now: () => number = Date.now,
  ) {}

  // The throttle lives with the run, not in a map on this object: a record
  // runs once at a time, and a map keyed by record would only grow.
  forRecord(activityRecordId: string): ProgressMark {
    let lastWriteAt: number | null = null;
    return () => {
      const at = this.now();
      if (lastWriteAt !== null && at - lastWriteAt < PROGRESS_MARK_INTERVAL_MS) return;
      lastWriteAt = at;
      void this.write(activityRecordId, new Date(at));
    };
  }

  // Only a record still running is moved: a write that lands after the
  // executor closed the record must not say the closed step made progress.
  private async write(activityRecordId: string, at: Date): Promise<void> {
    try {
      await this.attempts().updateWhile([activityRecordId], ['in_progress'], {
        lastProgressAt: at,
      });
    } catch (error) {
      getLogger().warn(
        {
          activityRecordId,
          err: error,
        },
        'progress_mark.write.failed',
      );
    }
  }
}
