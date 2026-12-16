// A redo rewound a CR out of its wait for a preview lease
// (_plans/rogo-preview-cap-and-build.md, 2.2): its `waiting` row goes and the
// CR's revision is bumped, so the page drops the wait (the redo can keep the
// CR in the same status, e.g. back to `cr_reviewer` within `final_review`).
// A `held` lease is never released here (`releaseWaitingLease`). Called by the
// workflow behind `wf.patched('preview-slot-wait')`, only when the wait
// unwinds with `RedoRequested`; a cancel leaves the row to the reaper.
//
// Repeat property (system proxy, unbounded retry): idempotent — a second call
// finds no waiting row and changes nothing.

import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import { releaseWaitingLease } from '../../../core/preview-leases/leave-wait.js';

import { withActivity } from './_correlation.js';

export interface LeavePreviewWaitInput {
  correlationId: string;
  changeRequestId: string;
}

export interface LeavePreviewWaitResult {
  // Whether a `waiting` row was removed.
  released: boolean;
}

export function makeLeavePreviewWaitFn(ports: Pick<WorkerPorts, 'previewLeases' | 'crChanges'>) {
  return function leavePreviewWaitFn(
    input: LeavePreviewWaitInput,
  ): Promise<LeavePreviewWaitResult> {
    return withActivity(input.correlationId, async () => {
      const released = await releaseWaitingLease(ports.previewLeases, input.changeRequestId);
      if (released) await ports.crChanges.bump(input.changeRequestId, 'preview.slot_taken');
      return { released };
    });
  };
}
