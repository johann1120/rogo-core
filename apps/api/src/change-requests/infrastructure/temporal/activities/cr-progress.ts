// The workflow's progress through the CR store (_plans/one-cr-store.md, 8.3): the run's first read
// and every transition. The workflow holds the change request's id, the generation and the version
// it last applied; what these return is the slice it decides on — the progress, never the whole
// document.
//
//   readCrProgressFn   a new run's first read (a start, a continue-as-new, a recovery's restart):
//                      the progress, and each gate's attempts read by their placement (8.4) — the
//                      run keeps them in memory from there, the progress never names one
//   applyCrChangesFn   the changes of one decision, in one write (one per checkpoint, the 8.1
//                      budget): fenced by the generation and version, receipted by the operation id
//                      the workflow derived (a retry carries the same), the index columns, the
//                      change request's own columns and `cr.state.changed` in the store's
//                      transaction; the events fanned out and the page signal bumped after it.

import type { CrProgressState } from '@rogo/api-schemas';
import { ApplicationFailure } from '@temporalio/common';
import { crLogger } from '../../../../logger.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import { CrProgressStaleError } from '../../../core/domain/cr-store/apply-progress.js';
import type { CrChange } from '../../../core/domain/cr-store/changes.js';
import { CrChangeRefusedError } from '../../../core/domain/cr-store/document.js';
import {
  CrGenerationMismatchError,
  CrReceiptConflictError,
  CrStoreMissingError,
} from '../../../core/domain/cr-store/errors.js';
import { type GateRecords, progressRecords } from '../../../core/state/progress-records.js';
import { withActivity } from './_correlation.js';

export interface CrProgressSliceResult {
  generation: number;
  version: number;
  progress: { state: CrProgressState; updatedAt: string } | null;
}

export interface CrProgressStartResult extends CrProgressSliceResult {
  gates: Record<string, GateRecords>;
}

export interface ReadCrProgressInput {
  changeRequestId: string;
  correlationId: string;
}

export interface ApplyCrChangesInput {
  changeRequestId: string;
  fence: { generation: number; version: number; opId: string };
  changes: CrChange[];
  correlationId: string;
  // Why the workflow wrote this revision (`step.entered`, `park.entered`, …), for the line below
  // only. Absent on a checkpoint with nothing named.
  checkpointReason?: string;
}

export function makeCrProgressFns(
  ports: Pick<WorkerPorts, 'crStore' | 'crProjection' | 'events' | 'crChanges' | 'changeRequests'>,
) {
  // Each gate's attempts of its current entry and its producer's accepted revises, by placement.
  async function gatesOf(
    crId: string,
    view: NonNullable<Awaited<ReturnType<WorkerPorts['crStore']['read']>>>['view'],
  ): Promise<Record<string, GateRecords>> {
    const progress = view.progress?.state;
    if (progress === undefined || Object.keys(progress.gates).length === 0) return {};
    const [attempts, definition] = await Promise.all([
      ports.crStore.attempts.placed(crId),
      ports.changeRequests.readDefinition(crId),
    ]);
    return { ...progressRecords({ progress, runs: view.runs ?? [], attempts, definition }).gates };
  }

  return {
    readCrProgressFn(input: ReadCrProgressInput): Promise<CrProgressStartResult> {
      return withActivity(input.correlationId, async () => {
        const read = await ports.crStore.read(input.changeRequestId);
        if (read === null) {
          crLogger(input.changeRequestId, { activityType: 'readCrProgressFn' }).warn(
            { nonRetryable: true },
            'cr.progress.missing',
          );
          throw ApplicationFailure.nonRetryable(
            `change request ${input.changeRequestId} has no CR store row`,
            'CrProjectionConflict',
          );
        }
        return {
          generation: read.generation,
          version: read.version,
          progress: read.view.progress ?? null,
          gates: await gatesOf(input.changeRequestId, read.view),
        };
      });
    },

    applyCrChangesFn(input: ApplyCrChangesInput): Promise<CrProgressSliceResult> {
      return withActivity(input.correlationId, async () => {
        // Every refusal is logged before it becomes a failure (failure-logging-and-diagnosis 2.6).
        const log = crLogger(input.changeRequestId, { activityType: 'applyCrChangesFn' });
        let write: Awaited<ReturnType<WorkerPorts['crProjection']['applyChanges']>>;
        try {
          write = await ports.crProjection.applyChanges(
            input.changeRequestId,
            input.fence,
            input.changes,
          );
        } catch (error) {
          if (error instanceof CrProgressStaleError) {
            log.warn(
              {
                err: error,
                nonRetryable: true,
                generation: input.fence.generation,
                current: error.current,
              },
              'cr.projection.stale',
            );
            throw ApplicationFailure.nonRetryable(
              'workflow generation or sequence is stale',
              'CrProjectionStale',
            );
          }
          if (
            error instanceof CrGenerationMismatchError ||
            error instanceof CrReceiptConflictError ||
            error instanceof CrChangeRefusedError ||
            error instanceof CrStoreMissingError
          ) {
            log.warn({ err: error, nonRetryable: true }, 'cr.projection.conflict');
            throw ApplicationFailure.nonRetryable(error.message, 'CrProjectionConflict');
          }
          log.warn({ err: error }, 'cr.projection.failed');
          throw error;
        }
        const progress = write.applied.view.progress ?? null;
        const state = progress?.state;
        if (state !== undefined)
          log.debug(
            {
              outcome: write.outcome,
              generation: state.generation,
              seq: state.seq,
              version: write.applied.version,
              executionEpoch: state.executionEpoch,
              // Where the CR stands, nested: the frame's own step ids are not this revision's.
              position: {
                stepKey: state.position.phaseStepKey ?? state.position.crStepKey,
                activityType: state.position.activityType,
                cycle: state.position.cycle,
              },
              park:
                state.park === null
                  ? null
                  : { id: state.park.id, kind: state.park.kind, cause: state.park.cause },
              paused: state.control.paused,
              lifecycle: state.lifecycle.kind,
              ...(input.checkpointReason !== undefined && {
                checkpointReason: input.checkpointReason,
              }),
            },
            'cr.state.projected',
          );
        // Retry fan-out even after the transaction already committed; only the outbox is deduped.
        for (const event of write.events) await ports.events.publish(event);
        await ports.crChanges.bump(input.changeRequestId, 'cr.status');
        return {
          generation: write.applied.generation,
          version: write.applied.version,
          progress,
        };
      });
    },
  };
}
