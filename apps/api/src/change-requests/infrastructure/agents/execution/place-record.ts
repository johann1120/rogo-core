// Where the executor's record sits in the run history (_plans/activity-data-model.md, 3.2 and
// 3.4): the run, the innermost round and the seat its insert writes (`run_id`, `round_id`,
// `seat_kind`, `seat_key`).
//
// - The workflow told the placement (`input.run` and `input.placement`): stored as told,
//   `source = 'workflow'`.
// - It did not (a change request started before Phase 2): placed by the one inference rule
//   (`inferRecordPlacement`, core/domain/infer-placement.ts), `source = 'inferred'`.
// - A Temporal retry of a record that is already placed keeps its placement: nothing is placed
//   again. One that is not yet placed (its first attempt ran on a build from before) is placed now.
//
// Never fails the activity: nothing reads a placement to decide progress, so a change request
// with no run yet (the run migration has not reached it), a step the rule cannot place, or a
// refused placement leaves the record unplaced, with a warning or an error naming why.

import { isOutsideRunActivity } from '@rogo/api-schemas';
import { getLogger } from '../../../../logger.js';
import type { AttemptPlacement } from '../../../core/domain/cr-store/attempt.js';
import { inferRecordPlacement } from '../../../core/domain/infer-placement.js';
import type { ExecuteActivityInput } from '../../../core/domain/inputs.js';
import {
  levelOpening,
  type PlacementSource,
  placementPath,
  type RoundOpening,
  type RoundPathLevel,
  roundPathOf,
  type Seat,
  seatOf,
} from '../../../core/domain/run-history.js';
import { getCrStore } from '../../../core/ports/CrStore.port.js';
import { getRecordPlacement } from '../../../core/ports/RecordPlacement.port.js';

// The record's placement, as the CR store's `attempts.start` writes it: the ids and the link —
// its round path, run and round numbers (one-cr-store 5.1).
export type PlacementColumns = AttemptPlacement;

export interface RecordPlace {
  columns: PlacementColumns;
  seat: Seat;
  // Why the round opened, as the call told it (the workflow's, or the rule's for a new round);
  // null when nothing told it (a retry keeping its placement, an inferred existing round).
  told: RoundOpening | null;
  // Written by the upsert's update as well: a retried record that had no placement yet.
  onUpdate: boolean;
}

function columnsOf(
  ids: { runId: string; roundId: string },
  link: { stepKey: string; run: number; round: number },
  seat: Seat,
): PlacementColumns {
  return { ...ids, ...link, seatKind: seat.kind, seatKey: seat.key };
}

function toldOf(path: readonly RoundPathLevel[]): RoundOpening | null {
  const inner = path.at(-1);
  return inner?.openedBy === undefined ? null : levelOpening(inner);
}

async function kept(
  changeRequestId: string,
  recordId: string,
): Promise<{ columns: PlacementColumns; seat: Seat } | null> {
  const link = await getCrStore().attempts.placementOf(changeRequestId, recordId);
  if (link === null) return null;
  const seat = { kind: link.seatKind, key: link.seatKey };
  return { columns: { ...link }, seat };
}

// What a placement line names: the record it is for (written before the record exists, so not
// yet in the run context) and its step folder key.
export interface PlacementLogIds {
  activityRecordId: string;
  stepKey: string;
}

// The path and source the record is placed by: the workflow's, or the rule's.
async function pathFor(
  input: ExecuteActivityInput,
  ids: PlacementLogIds,
): Promise<{ runNumber: number; path: RoundPathLevel[]; source: PlacementSource } | null> {
  const told = placementPath(input);
  if (input.run !== undefined && told !== undefined) {
    return { runNumber: input.run, path: told, source: 'workflow' };
  }
  const inferred = await inferRecordPlacement({
    changeRequestId: input.changeRequestId,
    ...(input.run !== undefined && { runNumber: input.run }),
    ...(input.stepId !== undefined && { stepId: input.stepId }),
    ...(input.phaseId !== undefined && { phaseId: input.phaseId }),
    ...(input.cycle !== undefined && { cycle: input.cycle }),
  });
  if (inferred.kind === 'unplaced') {
    getLogger().warn({ ...ids, reason: inferred.reason }, 'executor.placement.unplaced');
    return null;
  }
  return inferred;
}

export async function placeRecord(
  input: ExecuteActivityInput,
  ids: PlacementLogIds,
  isRetry: boolean,
): Promise<RecordPlace | null> {
  // The records outside runs and rounds — the intake, the base run — are not placed, and not a
  // warning (`OUTSIDE_RUN_ACTIVITY_TYPES`).
  if (isOutsideRunActivity(input.activityType)) return null;
  try {
    if (isRetry && input.recordId !== undefined) {
      const own = await kept(input.changeRequestId, ids.activityRecordId);
      if (own !== null) return { ...own, told: null, onUpdate: false };
    }
    const target = await pathFor(input, ids);
    if (target === null) return null;
    const seat = seatOf(input.panel);
    const placement = await getRecordPlacement().place({
      changeRequestId: input.changeRequestId,
      runNumber: target.runNumber,
      path: target.path,
      seat,
      source: target.source,
    });
    const inner = target.path.at(-1);
    return {
      columns: columnsOf(
        placement,
        { stepKey: roundPathOf(target.path), run: target.runNumber, round: inner?.round ?? 1 },
        seat,
      ),
      seat,
      told: toldOf(target.path),
      onUpdate: isRetry,
    };
  } catch (error) {
    getLogger().error({ ...ids, err: error }, 'executor.placement.failed');
    return null;
  }
}
