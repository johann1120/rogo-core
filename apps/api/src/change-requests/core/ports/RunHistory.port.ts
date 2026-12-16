// Run history, read (_plans/activity-data-model.md, 1.4): a change request's runs, the workflow
// steps each run reached and their rounds, the steps nested in a round, and the records placed in
// a round or in the current run. The structure `RecordPlacement` writes; every reader asks it
// instead of inferring run, step or round from JSON, timestamps, paths or activity types. History
// only: progress stays the workflow's (`CrState`), and nothing here decides what runs next.
//
// Orders are fixed: runs and rounds by number, steps by step index then key, records by creation.

import type { CrRun, PlacedRecord, RunStep, StepRound } from '../domain/run-history.js';

export interface IRunHistory {
  // The change request's current run (its CR store document's `currentRunId`, one-cr-store 6.1);
  // null before the first start and after a
  // stranded reset ended it.
  currentRun(changeRequestId: string): Promise<CrRun | null>;
  // Every run of the change request, by number.
  runs(changeRequestId: string): Promise<CrRun[]>;
  // The run's top-level steps (no parent round).
  stepsOf(runId: string): Promise<RunStep[]>;
  roundsOf(runStepId: string): Promise<StepRound[]>;
  // The steps nested in a round (implementation's round → its phases; a phase's → its steps).
  childStepsOf(roundId: string): Promise<RunStep[]>;
  // The records placed in the round (its attempts, every seat).
  recordsOfRound(roundId: string): Promise<PlacedRecord[]>;
  // Every record placed in the change request's current run; none when it has no current run.
  currentRunRecords(changeRequestId: string): Promise<PlacedRecord[]>;
}

let impl: IRunHistory | undefined;
export function registerRunHistory(value: IRunHistory): void {
  impl = value;
}
export function getRunHistory(): IRunHistory {
  if (impl === undefined) throw new Error('IRunHistory not wired.');
  return impl;
}
// The wired run history, or undefined where none is wired (a unit spec that wires only the record
// repository). Readers scope through `currentRunRecordsOf` (`domain/run-history-scope.ts`), which
// treats an unwired history as "never had a run": every record, today's behaviour.
export function findRunHistory(): IRunHistory | undefined {
  return impl;
}
export function resetRunHistory(): void {
  impl = undefined;
}
