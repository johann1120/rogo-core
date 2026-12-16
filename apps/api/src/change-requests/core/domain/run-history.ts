// Run history (_plans/activity-data-model.md, "Target design"): run · step · round as stored
// facts. A change request's runs (one per start-over), the workflow steps each run reached (nested
// where the workflow nests them: implementation → `phase-<n>` → a phase's step), the rounds of work
// of each step, and the seat a record is inside its round. The workflow decides every one of these
// (`CrProgressState.run`, `CrProgressState.rounds`, the seat it already tells); `RecordPlacement` stores them and
// `RunHistory` reads them. Nothing here is read to decide progress — that stays the workflow's.
//
// The rules below are pure: the seat of a panel call, why a round opened, the shape a path must
// have, and which run a start opens. The adapters and the fakes share them.

import { type CrRoundPath, phaseRoundStepKey, roundPathKey } from '@rogo/api-schemas';

import type { PanelExecution } from './activity-panel.js';
import type { RoundOpenedBy, RoundPathLevel, RunStepKind } from './inputs/placement.js';

export type { RoundOpenedBy, RoundPathLevel, RunStepKind } from './inputs/placement.js';

// ---- Entities ----------------------------------------------------------------------------------

// `start` — the change request's first run; `restart` — every later one (a start-over redo, or the
// draft's next start after a stranded reset).
export type RunReason = 'start' | 'restart';
// Why a run ended: a start-over opened the next one, or a stranded reset put the CR back to draft.
export type RunEndReason = 'restarted' | 'stranded_reset';

// What opens a run, and what makes opening it idempotent: one run per first start, one per
// start-over redo request.
export type RunCause = { kind: 'start' } | { kind: 'restart'; redoRequestId: string };

export interface CrRun {
  id: string;
  changeRequestId: string;
  // 1, 2, … per change request.
  number: number;
  reason: RunReason;
  // The start-over's redo request; null on `start` and on a start after a stranded reset.
  redoRequestId: string | null;
  startedAt: Date;
  startedBy: string | null;
  // Both null while the run is current.
  endedAt: Date | null;
  endReason: RunEndReason | null;
  // Who wrote the row: `workflow` — `openRun`, at a start or a start-over; `inferred` — the
  // migration that opened run 1 for a change request started before run history
  // (20261102120000_run_history_open_run_one); `backfill` — the Phase 4 script.
  source: PlacementSource;
}

// A workflow step a run reached: what `CrProgressState.steps` holds, never an activity type or a seat.
export interface RunStep {
  id: string;
  runId: string;
  // The round it is nested in; null at the top level.
  parentRoundId: string | null;
  // The workflow step id; `phase-<n>` for a phase.
  stepKey: string;
  phaseNumber: number | null;
  stepIndex: number;
  kind: RunStepKind;
}

// Who decided a round's placement: the workflow told it, a rule inferred it for a run from before
// the workflow told it, or the backfill wrote it.
export type PlacementSource = 'workflow' | 'inferred' | 'backfill';

// One time a step began a cycle of work in its run, numbered 1, 2, … per step, never reset inside
// the run. The gate cycle is kept as what it is — the gate's budget counter — not the identity.
export interface StepRound {
  id: string;
  runStepId: string;
  runId: string;
  number: number;
  openedBy: RoundOpenedBy;
  redoRequestId: string | null;
  gateCycle: number | null;
  phaseId: string | null;
  openedAt: Date;
  source: PlacementSource;
}

// Who did the work inside a step's round: a single agent, a panel member, or the consolidator —
// the kinds the workflow already uses (`crActiveExecutionOwnerSchema.seat`).
export type SeatKind = 'single' | 'panel_member' | 'panel_consolidator';
export interface Seat {
  kind: SeatKind;
  key: string;
}

// Where one record sits: the ids its insert writes (`run_id`, `round_id`) and its seat
// (`seat_kind`, `seat_key`).
export interface Placement {
  runId: string;
  roundId: string;
  seat: Seat;
}

// A record as the run history lists it: enough to place and order it; the rest is the record's
// own repository's to read by its id.
export interface PlacedRecord {
  id: string;
  activityType: string;
  runId: string | null;
  roundId: string | null;
  seat: Seat | null;
  status: string;
  attemptNumber: number;
  createdAt: Date;
}

// ---- Seats -------------------------------------------------------------------------------------

export const SINGLE_SEAT: Seat = { kind: 'single', key: 'main' };
const CONSOLIDATOR_KEY = 'consolidator';

// The seat a call runs in, from its panel (`ExecuteActivityInput.panel`): none is the single seat,
// a member is its own key, the consolidator is one seat. The same rule the workflow uses for a
// continuation's owner (`continuationSeat`, v9-workflow.ts).
export function seatOf(panel: PanelExecution | undefined): Seat {
  if (panel === undefined) return SINGLE_SEAT;
  if (panel.role === 'member') return { kind: 'panel_member', key: panel.key };
  return { kind: 'panel_consolidator', key: CONSOLIDATOR_KEY };
}

// ---- Why a round opened ------------------------------------------------------------------------

export interface RoundOpening {
  openedBy: RoundOpenedBy;
  redoRequestId: string | null;
}

// The `openedBy` rule (Phase 2.2), decided once when the round is made: `redo` with its request
// when the step re-enters after an applied redo, `send_back` when the gate cycle is past 1, else
// `first`. A redo wins over the cycle: a redo resets the cycle to 1, but its round is the redo's.
export function roundOpening(input: {
  cycle: number | null | undefined;
  appliedRedoRequestId?: string | null | undefined;
}): RoundOpening {
  const redo = input.appliedRedoRequestId ?? null;
  if (redo !== null) return { openedBy: 'redo', redoRequestId: redo };
  if ((input.cycle ?? 1) > 1) return { openedBy: 'send_back', redoRequestId: null };
  return { openedBy: 'first', redoRequestId: null };
}

// The opening of one level of a path, for the round row made there if none is yet. A level that
// says it is taken as said; otherwise a round past 1 of a gate reads as its gate cycle says, and
// anything else as `first`. (The innermost level carries the activity input's own `openedBy`,
// copied onto it by `placementPath`.)
export function levelOpening(level: RoundPathLevel): RoundOpening {
  if (level.openedBy !== undefined) {
    return {
      openedBy: level.openedBy,
      redoRequestId: level.openedBy === 'redo' ? (level.redoRequestId ?? null) : null,
    };
  }
  return roundOpening({ cycle: level.gateCycle, appliedRedoRequestId: level.redoRequestId });
}

// The activity input's placement as `place` takes it: the path, with the input's top-level
// `openedBy` / `redoRequestId` (which describe the innermost round) copied onto its innermost
// level where that level does not say its own. Undefined when the input carries no path (a call
// from before run history).
export function placementPath(input: {
  placement?: readonly RoundPathLevel[];
  openedBy?: RoundOpenedBy;
  redoRequestId?: string;
}): RoundPathLevel[] | undefined {
  if (input.placement === undefined || input.placement.length === 0) return undefined;
  const levels = input.placement.map((level) => ({ ...level }));
  const inner = levels.at(-1);
  if (inner !== undefined) {
    if (inner.openedBy === undefined && input.openedBy !== undefined) {
      inner.openedBy = input.openedBy;
    }
    if (inner.redoRequestId === undefined && input.redoRequestId !== undefined) {
      inner.redoRequestId = input.redoRequestId;
    }
  }
  return levels;
}

// ---- Step paths --------------------------------------------------------------------------------

// What `place` refuses: an empty path, a round below 1, more than the three levels the workflow
// nests (CR step → phase → phase step), a second level that is not a `phase-<n>` phase step, or a
// phase's step whose phase number is not its phase's. Null when the path is good.
export function pathProblem(path: readonly RoundPathLevel[]): string | null {
  if (path.length === 0) return 'the path is empty';
  if (path.length > 3) return `the path has ${String(path.length)} levels; at most 3 nest`;
  for (const [depth, level] of path.entries()) {
    const problem = levelProblem(level, depth) ?? nestingProblem(level, depth, path[1]);
    if (problem !== null) return problem;
  }
  return null;
}

// One level on its own: its round and its step key.
function levelProblem(level: RoundPathLevel, depth: number): string | null {
  if (!Number.isInteger(level.round) || level.round < 1) {
    return `level ${String(depth)} (${level.stepKey}) has round ${String(level.round)}`;
  }
  if (level.stepKey === '' || level.stepKey.includes('/') || level.stepKey.includes('~')) {
    return `level ${String(depth)} has step key '${level.stepKey}'`;
  }
  return null;
}

// One level where it sits: only the second is a phase, keyed by its number; the top is in no
// phase; a phase's step is in its phase.
function nestingProblem(
  level: RoundPathLevel,
  depth: number,
  phase: RoundPathLevel | undefined,
): string | null {
  const isPhase = level.kind === 'phase';
  if (depth === 1 && !isPhase) return `level 1 (${level.stepKey}) is not a phase`;
  if (depth !== 1 && isPhase) return `level ${String(depth)} (${level.stepKey}) is a phase`;
  if (
    isPhase &&
    (level.phaseNumber === null || level.stepKey !== phaseRoundStepKey(level.phaseNumber))
  ) {
    return `phase level '${level.stepKey}' does not match phase ${String(level.phaseNumber)}`;
  }
  if (depth === 0 && level.phaseNumber !== null) {
    return `top level (${level.stepKey}) has a phase number`;
  }
  if (depth === 2 && level.phaseNumber !== phase?.phaseNumber) {
    return `phase step '${level.stepKey}' is not in phase ${String(phase?.phaseNumber)}`;
  }
  return null;
}

export function assertPath(path: readonly RoundPathLevel[]): void {
  const problem = pathProblem(path);
  if (problem !== null) throw new Error(`run history: bad placement path — ${problem}`);
}

// The path's key in `CrProgressState.rounds` (`roundPathKey`): the levels' step keys, outermost first.
export function roundPathOf(path: readonly RoundPathLevel[]): CrRoundPath {
  assertPath(path);
  const [step, phase, phaseStep] = path;
  return roundPathKey({
    stepId: step?.stepKey ?? '',
    ...(phase?.phaseNumber != null && { phaseNumber: phase.phaseNumber }),
    ...(phaseStep !== undefined && { phaseStepId: phaseStep.stepKey }),
  });
}

// ---- Which run a start opens -------------------------------------------------------------------

// What `openRun` does for a cause, given the change request's runs (any order). `existing`: the
// cause's run is already there — a repeat finds it. `open`: insert run `number` with `reason`,
// ending `ends` (the current run, when one is open) as `restarted`.
//
// A first start's repeat is the CR's current open run. A start with no open run opens the next one:
// run 1 (`start`), or — after a stranded reset ended the current run — the next number as a
// `restart` with no request (one `start` run per change request). A start-over's repeat is the run
// of its redo request; otherwise it ends the open run and opens the next.
export type RunOpening =
  | { kind: 'existing'; run: CrRun }
  | {
      kind: 'open';
      number: number;
      reason: RunReason;
      redoRequestId: string | null;
      ends: CrRun | null;
    };

export function runOpening(cause: RunCause, runs: readonly CrRun[]): RunOpening {
  const open = runs.find((run) => run.endedAt === null) ?? null;
  const number = runs.reduce((max, run) => Math.max(max, run.number), 0) + 1;
  if (cause.kind === 'start') {
    if (open !== null) return { kind: 'existing', run: open };
    return {
      kind: 'open',
      number,
      reason: runs.some((run) => run.reason === 'start') ? 'restart' : 'start',
      redoRequestId: null,
      ends: null,
    };
  }
  const mine = runs.find((run) => run.redoRequestId === cause.redoRequestId);
  if (mine !== undefined) return { kind: 'existing', run: mine };
  return {
    kind: 'open',
    number,
    reason: 'restart',
    redoRequestId: cause.redoRequestId,
    ends: open,
  };
}
