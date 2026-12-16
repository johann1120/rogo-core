// Activity records as rows (cr:test seeds). The executor writes its own
// records through Prisma directly; this port exists for the two things a seed
// needs — read every record of a CR, and insert the records an instantiated
// CR inherits — so the seed service stays behind ports and runs on the fakes.

import type { ActivityRecordRow } from '../domain/activity-record.js';
import type { CrRun, Placement, RunStep, StepRound } from '../domain/run-history.js';

export type NewActivityRecord = Omit<ActivityRecordRow, 'id' | 'createdAt' | 'updatedAt'> & {
  // Seed restore allocates every identity before copying cross-record provenance.
  id?: string;
  // Where the record sits (`run_id`, `round_id`, `seat_kind`, `seat_key`): a round of the
  // `RestoredRunHistory` inserted with it. Absent or null leaves it unplaced.
  placement?: Placement | null;
};

// The runs, run steps and step rounds an instantiated seed restores for its new change request
// (_plans/activity-data-model.md 3.6), with their ids already allocated: inserted before the
// records that sit in them, and `currentRunId` becomes the CR's current run (its CR store
// document's, `runsRestored`, one-cr-store 6.1).
export interface RestoredRunHistory {
  runs: readonly CrRun[];
  steps: readonly RunStep[];
  rounds: readonly StepRound[];
  currentRunId: string | null;
}

export interface IActivityRecordRepository {
  listForChangeRequest(changeRequestId: string): Promise<ActivityRecordRow[]>;
  // One write: `history` (when given) first, then the records, so every placement names a round
  // that exists. Every row and every run belongs to the same change request.
  insertMany(
    rows: readonly NewActivityRecord[],
    history?: RestoredRunHistory,
  ): Promise<ActivityRecordRow[]>;
}

let _impl: IActivityRecordRepository | undefined;

export function registerActivityRecordRepository(impl: IActivityRecordRepository): void {
  _impl = impl;
}

export function getActivityRecordRepository(): IActivityRecordRepository {
  if (!_impl) {
    throw new Error('IActivityRecordRepository not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetActivityRecordRepository(): void {
  _impl = undefined;
}
