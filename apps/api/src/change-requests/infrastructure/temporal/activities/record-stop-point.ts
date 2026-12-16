// The run at its stop point (_plans/mvp-rework/10-cr-orchestration.md): it arrived (its row's
// `stopped_at` set, any earlier release cleared — a redone design waits for a new release), it left
// (`stopped_at` cleared), or it reached or passed its stop with no wait (a seeded slice past it): its
// release is recorded as `system:no-stop`, so its row reads implementing. The row is the
// Dispatcher's one view of the stop; the CR page refetches on the bump.
//
// Repeat property (system proxy, unbounded retry): idempotent — each `at` sets the same columns to
// the same values again (`passed` only while no release is recorded), and a second bump only
// refetches.

import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import { CrStaleVersionError, CrStoreMissingError } from '../../../core/domain/cr-store/errors.js';
import type { StopAfter, StopPointAt } from '../../../core/domain/stop-point.js';
import { withActivity } from './_correlation.js';

export interface RecordStopPointInput {
  correlationId: string;
  changeRequestId: string;
  stopAfter: StopAfter;
  // The row's `stepIndex` the run waits in front of.
  stepIndex: number;
  // The arrival (`stopEpoch`) this is about.
  epoch: number;
  at: StopPointAt;
  // When it happened, the workflow's time: a retry carries the same, so its receipt holds.
  when: string;
}

// Through the CR store's `stopReached` (one-cr-store 7.5): the document's stop and the row's
// columns in one write. Its operation id names the arrival and what happened to it, so a retry
// applies it once; a write that lost a race decides again on the document it was handed.
export function makeRecordStopPointFn(ports: Pick<WorkerPorts, 'crStore' | 'crChanges'>) {
  return function recordStopPointFn(input: RecordStopPointInput): Promise<void> {
    return withActivity(input.correlationId, async () => {
      const opId = `stop:${input.changeRequestId}:e${String(input.epoch)}:${input.at}`;
      const change = {
        kind: 'stopReached' as const,
        at: input.at,
        stopAfter: input.stopAfter,
        stepIndex: input.stepIndex,
        epoch: input.epoch,
        when: input.when,
      };
      for (let attempt = 1; ; attempt += 1) {
        const read = await ports.crStore.read(input.changeRequestId);
        if (read === null) throw new CrStoreMissingError(input.changeRequestId);
        try {
          await ports.crStore.apply(
            input.changeRequestId,
            { generation: read.generation, version: read.version, opId },
            change,
          );
          break;
        } catch (error) {
          if (!(error instanceof CrStaleVersionError) || attempt >= 8) throw error;
        }
      }
      await ports.crChanges.bump(input.changeRequestId, 'cr.stop_point');
    });
  };
}
