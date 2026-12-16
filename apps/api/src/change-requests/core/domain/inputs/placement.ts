// Where an activity's record sits in the run history (_plans/activity-data-model.md, "Target
// design"): the run, and the path of workflow steps and their rounds down to the innermost round
// the record is an attempt in. The workflow tells it (`CrProgressState.run`, `CrProgressState.rounds`); the
// executor stores it through `RecordPlacement.place` and never infers it.

// A run step's kind: the workflow's step kinds (`CrProgressStep.kind`), plus `phase` for the
// `phase-<n>` step implementation's round holds per phase.
export type RunStepKind = 'activity' | 'gate_cycle' | 'child_workflow' | 'phase';

// Why a round opened: the step's first entry, a gate's send-back (cycle > 1), or a redo.
export type RoundOpenedBy = 'first' | 'send_back' | 'redo';

// One level of the path, outermost first: a CR step, or implementation → `phase-<n>` → phase step.
export interface RoundPathLevel {
  // The workflow step id (`phase-<n>` for a phase), without the cycle, activity type or seat.
  stepKey: string;
  // The phase's number on a phase and its steps; null outside a phase.
  phaseNumber: number | null;
  stepIndex: number;
  kind: RunStepKind;
  // This level's round number (`CrProgressState.rounds` at its path), 1-based.
  round: number;
  // The gate's cycle (its budget counter) on a gate's round; null outside a gate.
  gateCycle: number | null;
  // The phase row the round ran for; null outside a phase.
  phaseId: string | null;
  // Why this level's round opened, and the redo request when a redo opened it — stored once, when
  // the round row is made (`RecordPlacement.place`); a later record in the same round changes
  // neither. Optional on every level: the activity input's top-level `openedBy` / `redoRequestId`
  // (`ExecuteActivityInput`) describe the innermost round and are copied onto the innermost level
  // where it says none (`placementPath`, run-history.ts); an outer level that says none reads its
  // opening from its gate cycle (`levelOpening`).
  openedBy?: RoundOpenedBy;
  redoRequestId?: string;
}
