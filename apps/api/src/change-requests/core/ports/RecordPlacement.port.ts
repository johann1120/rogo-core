// Run history, write (_plans/activity-data-model.md, 1.4): the one writer of runs, run steps and
// step rounds — the CR store document's `runs` and `currentRunId` (one-cr-store 6.1; its one
// implementation `CrStoreRecordPlacement`, core/run-history/cr-store-runs.ts). The workflow
// decides every fact (the run, the step path, each level's round, the seat, why a round opened);
// this port only stores what it is told.
//
// - `openRun` — a start or a start-over opens a run, idempotent by its cause (`runOpening`,
//   run-history.ts): a repeat of the same first start, or of the same start-over redo request,
//   returns the run it opened. Otherwise one write ends the open run (`restarted`), adds the next
//   number and makes it the current run.
// - `endRun` — a stranded reset ends the current run (`stranded_reset`) and clears the current
//   run; the draft's next start opens the next run. Idempotent: no open run, nothing.
// - `place` — makes each run step and step round along the path that is not there yet, and
//   answers the ids the attempt is placed under; parallel panel members that reach the same round
//   at once all answer the one round (a lost race decides again on the document). A round is made
//   once: its `openedBy`, `redoRequestId`, `gateCycle`, `phaseId` and `source` are the first
//   placement's; a later placement in the same round finds it unchanged. Refuses a path
//   `pathProblem` refuses, a run number the change request does not have, and a round for a phase
//   its document does not hold.

import type {
  CrRun,
  Placement,
  PlacementSource,
  RoundPathLevel,
  RunCause,
  Seat,
} from '../domain/run-history.js';

export interface OpenRunInput {
  changeRequestId: string;
  cause: RunCause;
  // The actor who started or restarted it; null for the system.
  startedBy: string | null;
}

export interface EndRunInput {
  changeRequestId: string;
  reason: 'stranded_reset';
}

export interface PlaceInput {
  changeRequestId: string;
  // The run's number (`CrState.run`).
  runNumber: number;
  // Outermost first; each level's `openedBy` / `redoRequestId` as `placementPath` gives them.
  path: readonly RoundPathLevel[];
  seat: Seat;
  source: PlacementSource;
}

export interface IRecordPlacement {
  openRun(input: OpenRunInput): Promise<CrRun>;
  // The run it ended; null when there was no open run.
  endRun(input: EndRunInput): Promise<CrRun | null>;
  place(input: PlaceInput): Promise<Placement>;
}

let impl: IRecordPlacement | undefined;
export function registerRecordPlacement(value: IRecordPlacement): void {
  impl = value;
}
export function getRecordPlacement(): IRecordPlacement {
  if (impl === undefined) throw new Error('IRecordPlacement not wired.');
  return impl;
}
export function resetRecordPlacement(): void {
  impl = undefined;
}
