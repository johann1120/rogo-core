// The one inference rule for a record's place in the run history (_plans/activity-data-model.md,
// 3.4): which run, which step path and which round a record is in when the workflow did not say —
// a call from a change request started before Phase 2, an old seed's records (3.6), and the
// backfill (4.1). Everywhere else the workflow tells the placement and nothing infers it.
//
// The rule:
//   - run   = the change request's current run (or the run number the call names);
//   - step  = the record's workflow step, never its activity type or seat: a CR step, or
//             implementation → `phase-<n>` → the phase's step (the activity type and a panel
//             member's `~m<n>` are the seat, `seatOf`, not part of the step);
//   - round = per level, the step's latest round; or a new one when a redo was applied since that
//             round opened, or (on a gate's level) when the gate cycle differs from the round's.
//             A new round's opening: `redo` with the request when a redo opened it, `send_back`
//             when the gate cycle is past 1, `redo` with no request for a later round at cycle 1
//             (a reset without one), else `first`. A level under a new round is new as well, and
//             inherits its redo.
//   - source = `inferred` (the backfill writes `backfill`).
//
// Two layers, so the backfill and the seed instantiation reuse the rule on facts they read
// themselves:
//   - pure: `inferPlacementPath(facts)` over the step's levels, the rounds already stored (the
//     latest round's children only are read), the record's cycle and the applied redos;
//     `placementLevels(definition, step)` builds the levels from a frozen definition;
//     `parseLegacyStepKey(stepKey, activityType)` reads a record's `inputData.stepKey` back to its
//     step, phase number, member and cycle.
//   - ports: `inferRecordPlacement(call)` reads those facts through RunHistory, RedoRequests,
//     PhaseService and the change request's frozen definition, and answers what
//     `RecordPlacement.place` takes (`source: 'inferred'`), or why it cannot place.

import { phaseRoundStepKey } from '@rogo/api-schemas';

import { buildDefaultDefinition } from '../pipeline/CodeWorkflowDefinitionService.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getPhaseService } from '../ports/PhaseService.port.js';
import { getRedoRequests } from '../ports/RedoRequests.port.js';
import { getRunHistory } from '../ports/RunHistory.port.js';
import type { DefinitionSnapshot } from './definition-snapshot.js';
import type { RoundOpenedBy, RoundPathLevel, RunStepKind } from './inputs/placement.js';
import type { CrRun, StepRound } from './run-history.js';
import type { WorkflowDefinitionRow } from './workflow.js';

// ---- Pure: the rule ----------------------------------------------------------------------------

// One level of a record's step, outermost first, without its round.
export interface InferenceLevel {
  stepKey: string;
  kind: RunStepKind;
  stepIndex: number;
  phaseNumber: number | null;
  phaseId: string | null;
}

// A round already stored (or, in the backfill, already decided) for one level's step.
export interface KnownRound {
  number: number;
  gateCycle: number | null;
  // When the round's work began: its row's `opened_at`; the backfill passes its first record's
  // start, since its rows are written long after.
  openedAt: Date;
  // The rounds of the steps nested in this round, by step key. Read on the latest round only.
  children?: Readonly<Record<string, readonly KnownRound[]>>;
}

export interface AppliedRedoFact {
  id: string;
  appliedAt: Date;
}

export interface InferPlacementFacts {
  // Outermost first: one level (a CR step) or three (implementation, `phase-<n>`, the phase step).
  levels: readonly InferenceLevel[];
  // The record's gate cycle (`ExecuteActivityInput.cycle`, the stepKey's `cycle-<n>`); 1 outside a
  // gate.
  cycle: number;
  // The rounds of the top level's step in the run; empty when the step has none yet.
  rounds: readonly KnownRound[];
  // The change request's applied redos, any order.
  redos: readonly AppliedRedoFact[];
  // When the record started. Redos applied after it are not counted (the backfill places records
  // long after they ran); absent for a record starting now.
  at?: Date;
}

function latestOf(rounds: readonly KnownRound[]): KnownRound | null {
  return rounds.reduce<KnownRound | null>(
    (latest, round) => (latest === null || round.number > latest.number ? round : latest),
    null,
  );
}

// The latest redo applied after `since` (and not after `at`), or null.
function redoSince(
  redos: readonly AppliedRedoFact[],
  since: Date,
  at: Date | undefined,
): AppliedRedoFact | null {
  const after = since.getTime();
  const until = at?.getTime() ?? Number.POSITIVE_INFINITY;
  return redos
    .filter((redo) => redo.appliedAt.getTime() > after && redo.appliedAt.getTime() <= until)
    .reduce<AppliedRedoFact | null>(
      (latest, redo) =>
        latest === null || redo.appliedAt.getTime() > latest.appliedAt.getTime() ? redo : latest,
      null,
    );
}

function openingOf(
  number: number,
  gateCycle: number | null,
  redo: AppliedRedoFact | null,
): { openedBy: RoundOpenedBy; redoRequestId?: string } {
  if (redo !== null) return { openedBy: 'redo', redoRequestId: redo.id };
  if ((gateCycle ?? 1) > 1) return { openedBy: 'send_back' };
  return { openedBy: number > 1 ? 'redo' : 'first' };
}

/**
 * The path `RecordPlacement.place` takes for a record the workflow did not place, by the rule at
 * the top of this file. Each level carries its round; a level whose round is new also carries
 * its opening (a reused round keeps the opening it was made with).
 */
export function inferPlacementPath(facts: InferPlacementFacts): RoundPathLevel[] {
  const path: RoundPathLevel[] = [];
  let known: readonly KnownRound[] = facts.rounds;
  // A level under a new round is new too, and opened by its parent's redo.
  let parentNew = false;
  let parentRedo: AppliedRedoFact | null = null;
  for (const [depth, level] of facts.levels.entries()) {
    const innermost = depth === facts.levels.length - 1;
    const gateCycle = innermost && level.kind === 'gate_cycle' ? facts.cycle : null;
    const latest: KnownRound | null = parentNew ? null : latestOf(known);
    const redo: AppliedRedoFact | null =
      latest === null ? parentRedo : redoSince(facts.redos, latest.openedAt, facts.at);
    const cycleMoved = latest !== null && gateCycle !== null && latest.gateCycle !== gateCycle;
    const next = facts.levels[depth + 1];
    if (latest !== null && redo === null && !cycleMoved) {
      path.push({ ...level, round: latest.number, gateCycle: latest.gateCycle });
      known = next === undefined ? [] : (latest.children?.[next.stepKey] ?? []);
      continue;
    }
    const number = (latest?.number ?? 0) + 1;
    path.push({ ...level, round: number, gateCycle, ...openingOf(number, gateCycle, redo) });
    known = [];
    parentNew = true;
    parentRedo = redo;
  }
  return path;
}

// The record's step, as the levels of a frozen definition: the CR step by its id, or — in a
// phase — the implementation step (the CR definition's `child_workflow`), the phase (`phase-<n>`,
// its index the phase number less one, as the workflow's phase order) and the phase step by its
// id. A step the definition does not hold is read off the code's default definition, as a seeded
// CR's records may name steps from before its slice; one neither holds is an `activity` at index 0.
// Null when a phase step's implementation step cannot be found.
export function placementLevels(
  definition: DefinitionSnapshot | null,
  step: { stepId: string; phase: { number: number; id: string } | null },
): InferenceLevel[] | null {
  const crSteps = stepsOf(definition?.cr, 'cr');
  if (step.phase === null) {
    return [
      { stepKey: step.stepId, ...own(crSteps, step.stepId), phaseNumber: null, phaseId: null },
    ];
  }
  const implementation = crSteps.find((row) => row.kind === 'child_workflow');
  if (implementation === undefined) return null;
  const phase = step.phase;
  return [
    {
      stepKey: implementation.id,
      kind: implementation.kind,
      stepIndex: implementation.stepIndex,
      phaseNumber: null,
      phaseId: null,
    },
    {
      stepKey: phaseRoundStepKey(phase.number),
      kind: 'phase',
      stepIndex: Math.max(0, phase.number - 1),
      phaseNumber: phase.number,
      phaseId: phase.id,
    },
    {
      stepKey: step.stepId,
      ...own(stepsOf(definition?.phase, 'phase'), step.stepId),
      phaseNumber: phase.number,
      phaseId: phase.id,
    },
  ];
}

type StepRows = readonly { id: string; stepIndex: number; kind: RunStepKind }[];

function own(rows: StepRows, id: string): { kind: RunStepKind; stepIndex: number } {
  const row = rows.find((candidate) => candidate.id === id);
  return { kind: row?.kind ?? 'activity', stepIndex: row?.stepIndex ?? 0 };
}

function stepsOf(row: WorkflowDefinitionRow | undefined, kind: 'cr' | 'phase'): StepRows {
  const fallback = buildDefaultDefinition(kind).steps;
  const frozen = row?.steps ?? [];
  return [...frozen, ...fallback.filter((step) => !frozen.some((mine) => mine.id === step.id))];
}

// A record's `inputData.stepKey` (`<stepId>--<activityType>[~m<n>]/cycle-<k>`, a phase step's
// `<stepId>` being `phase-<n>--<templateStepId>`) read back: the workflow step id, the phase
// number when in a phase, the panel member's key, and the cycle. Null for any other shape.
export interface LegacyStep {
  stepId: string;
  phaseNumber: number | null;
  memberKey: string | null;
  cycle: number;
}

const CYCLE_RE = /^(.+)\/cycle-(\d{1,6})$/;
const MEMBER_RE = /^(.+)~(m\d{1,6})$/;
const PHASE_RE = /^phase-([1-9]\d{0,5})--(.+)$/;

export function parseLegacyStepKey(stepKey: string, activityType: string): LegacyStep | null {
  const cycled = CYCLE_RE.exec(stepKey);
  const body = cycled?.[1];
  const cycle = Number(cycled?.[2]);
  if (body === undefined || !Number.isInteger(cycle) || cycle < 1) return null;
  const member = MEMBER_RE.exec(body);
  const seatless = member?.[1] ?? body;
  const suffix = `--${activityType}`;
  if (!seatless.endsWith(suffix)) return null;
  const stepPart = seatless.slice(0, -suffix.length);
  const phase = PHASE_RE.exec(stepPart);
  const stepId = phase?.[2] ?? stepPart;
  if (stepId === '' || stepId.includes('/') || stepId.includes('~')) return null;
  return {
    stepId,
    phaseNumber: phase?.[1] === undefined ? null : Number(phase[1]),
    memberKey: member?.[2] ?? null,
    cycle,
  };
}

// ---- Through the ports: a live call from before Phase 2 ----------------------------------------

export interface InferenceCall {
  changeRequestId: string;
  // The run the call names (`ExecuteActivityInput.run`) when it names one; else the current run.
  runNumber?: number;
  // The workflow step id and phase the call names (`ExecuteActivityInput.stepId` / `phaseId`).
  stepId?: string;
  phaseId?: string;
  cycle?: number;
}

export type InferredPlacement =
  | { kind: 'placed'; runNumber: number; path: RoundPathLevel[]; source: 'inferred' }
  | { kind: 'unplaced'; reason: 'no_run' | 'no_step' | 'no_phase' | 'no_implementation_step' };

function knownOf(round: StepRound): KnownRound {
  return { number: round.number, gateCycle: round.gateCycle, openedAt: round.openedAt };
}

// The stored rounds of the path's top step in `run`, the latest round of each level carrying the
// rounds of the next level's step under it.
async function storedRounds(run: CrRun, levels: readonly InferenceLevel[]): Promise<KnownRound[]> {
  const history = getRunHistory();
  const steps = await history.stepsOf(run.id);
  const top = steps.find((s) => s.stepKey === levels[0]?.stepKey);
  if (top === undefined) return [];
  let rows = await history.roundsOf(top.id);
  const rounds = rows.map((round) => knownOf(round));
  let at: KnownRound[] = rounds;
  for (const next of levels.slice(1)) {
    const latestRow = rows.reduce<StepRound | null>(
      (latest, row) => (latest === null || row.number > latest.number ? row : latest),
      null,
    );
    const latest = at.find((round) => round.number === latestRow?.number);
    if (latestRow === null || latest === undefined) break;
    const children = await history.childStepsOf(latestRow.id);
    const child = children.find((s) => s.stepKey === next.stepKey);
    if (child === undefined) break;
    rows = await history.roundsOf(child.id);
    const childRounds = rows.map((round) => knownOf(round));
    latest.children = { [next.stepKey]: childRounds };
    at = childRounds;
  }
  return rounds;
}

async function runNumbered(changeRequestId: string, runNumber: number): Promise<CrRun | null> {
  const runs = await getRunHistory().runs(changeRequestId);
  return runs.find((run) => run.number === runNumber) ?? null;
}

/**
 * Where a call the workflow did not place goes, by the rule above: what `RecordPlacement.place`
 * takes, `source: 'inferred'`; or why it cannot be placed (no run — a CR the run migration has not
 * reached —, no step id, a phase that is not there, a definition with no implementation step).
 * The caller decides what an unplaced record does; the executor inserts it without a placement.
 */
export async function inferRecordPlacement(call: InferenceCall): Promise<InferredPlacement> {
  const history = getRunHistory();
  const run =
    call.runNumber === undefined
      ? await history.currentRun(call.changeRequestId)
      : await runNumbered(call.changeRequestId, call.runNumber);
  if (run === null) return { kind: 'unplaced', reason: 'no_run' };
  if (call.stepId === undefined) return { kind: 'unplaced', reason: 'no_step' };
  let phase: { number: number; id: string } | null = null;
  if (call.phaseId !== undefined) {
    const row = await getPhaseService().findById(call.phaseId);
    if (row === null) return { kind: 'unplaced', reason: 'no_phase' };
    phase = { number: row.phaseNumber, id: row.id };
  }
  const definition = await getChangeRequestService().readDefinition(call.changeRequestId);
  const levels = placementLevels(definition, { stepId: call.stepId, phase });
  if (levels === null) return { kind: 'unplaced', reason: 'no_implementation_step' };
  const [rounds, requests] = await Promise.all([
    storedRounds(run, levels),
    getRedoRequests().list(call.changeRequestId),
  ]);
  const redos = requests.flatMap((request) =>
    request.appliedAt === null ? [] : [{ id: request.id, appliedAt: request.appliedAt }],
  );
  const path = inferPlacementPath({ levels, cycle: call.cycle ?? 1, rounds, redos });
  return { kind: 'placed', runNumber: run.number, path, source: 'inferred' };
}
