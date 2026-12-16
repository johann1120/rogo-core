// cr:test seeds — the run history a seed carries (_plans/activity-data-model.md 3.6).
//
// capture      the source CR's runs, run steps and step rounds that hold a seed record (and the
//              rounds and steps those nest in), with each record's placement — the source's ids,
//              numbers, nesting and round facts.
// restore      the same tree under new ids for the instantiated CR, each record's placement
//              re-keyed onto it, the source's current run the new CR's current run.
//
// The intake record is never placed: it is the one record outside runs and rounds, and the new
// CR's own intake (made with it) stays so. A seed captured before run history carries no tree;
// its records are placed by inference (`inferSeedPlacement`, SeedService) instead.

import { type CrRoundPath, roundPathKey } from '@rogo/api-schemas';

import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import {
  inferPlacementPath,
  type KnownRound,
  parseLegacyStepKey,
  placementLevels,
} from '../domain/infer-placement.js';
import type { RoundPathLevel } from '../domain/inputs/placement.js';
import {
  type CrRun,
  levelOpening,
  type PlacedRecord,
  type Placement,
  pathProblem,
  type RunStep,
  type Seat,
  SINGLE_SEAT,
  type StepRound,
} from '../domain/run-history.js';
import type {
  NewActivityRecord,
  RestoredRunHistory,
} from '../ports/ActivityRecordRepository.port.js';
import type { IRunHistory } from '../ports/RunHistory.port.js';

import { INTAKE_RECORD_TYPE } from './boundaries.js';
import type { SeedPlacement, SeedRecord, SeedRunHistory } from './manifest.js';

type RunHistoryReader = Pick<
  IRunHistory,
  'currentRun' | 'runs' | 'stepsOf' | 'roundsOf' | 'childStepsOf' | 'recordsOfRound'
>;

export interface CapturedRunHistory {
  runHistory: SeedRunHistory;
  // By source record id; a record the source never placed has none.
  placements: ReadonlyMap<string, SeedPlacement>;
}

interface SourceTree {
  runs: CrRun[];
  steps: RunStep[];
  rounds: StepRound[];
  placed: Map<string, PlacedRecord>;
}

async function sourceTree(reader: RunHistoryReader, crId: string): Promise<SourceTree> {
  const tree: SourceTree = {
    runs: await reader.runs(crId),
    steps: [],
    rounds: [],
    placed: new Map(),
  };
  async function walk(steps: readonly RunStep[]): Promise<void> {
    for (const step of steps) {
      tree.steps.push(step);
      for (const round of await reader.roundsOf(step.id)) {
        tree.rounds.push(round);
        for (const record of await reader.recordsOfRound(round.id))
          tree.placed.set(record.id, record);
        await walk(await reader.childStepsOf(round.id));
      }
    }
  }
  for (const run of tree.runs) await walk(await reader.stepsOf(run.id));
  return tree;
}

// The source's tree as far as the seed's records reach. Null when the source has no run, or none
// of the seed's records is placed (a CR started before run history): the seed then carries no
// tree, and its records are placed by inference at instantiation, as an old seed's are.
export async function captureRunHistory(
  reader: RunHistoryReader,
  crId: string,
  records: readonly SeedRecord[],
): Promise<CapturedRunHistory | null> {
  const tree = await sourceTree(reader, crId);
  if (tree.runs.length === 0) return null;
  const stepById = new Map(tree.steps.map((step) => [step.id, step]));
  const roundById = new Map(tree.rounds.map((round) => [round.id, round]));

  const placements = new Map<string, SeedPlacement>();
  const keptRounds = new Set<string>();
  for (const record of records) {
    if (record.activityType === INTAKE_RECORD_TYPE) continue;
    const placed = tree.placed.get(record.id);
    if (placed?.roundId == null || placed.runId === null || placed.seat === null) continue;
    placements.set(record.id, {
      runId: placed.runId,
      roundId: placed.roundId,
      seatKind: placed.seat.kind,
      seatKey: placed.seat.key,
    });
    // The round and every round it nests in (a phase step's round → its phase's → implementation's).
    for (let round = roundById.get(placed.roundId); round !== undefined; ) {
      keptRounds.add(round.id);
      const parent = stepById.get(round.runStepId)?.parentRoundId ?? null;
      round = parent === null ? undefined : roundById.get(parent);
    }
  }
  // A source whose records the run history never placed (records from before it, the run the
  // migration opened for them) carries no tree: the seed is placed by inference, as an old one.
  if (placements.size === 0) return null;
  const rounds = tree.rounds.filter((round) => keptRounds.has(round.id));
  const keptSteps = new Set(rounds.map((round) => round.runStepId));
  const steps = tree.steps.filter((step) => keptSteps.has(step.id));
  const current = await reader.currentRun(crId);
  const keptRuns = new Set(rounds.map((round) => round.runId));
  if (current !== null) keptRuns.add(current.id);
  const runs = tree.runs.filter((run) => keptRuns.has(run.id));

  return {
    placements,
    runHistory: {
      currentRunId: current?.id ?? null,
      runs: runs.map((run) => ({
        id: run.id,
        number: run.number,
        reason: run.reason,
        startedAt: run.startedAt.toISOString(),
        startedBy: run.startedBy,
        endedAt: run.endedAt?.toISOString() ?? null,
        endReason: run.endReason,
        source: run.source,
      })),
      steps: steps.map((step) => ({ ...step })),
      rounds: rounds.map((round) => ({ ...round, openedAt: round.openedAt.toISOString() })),
    },
  };
}

export interface RestoredSeedRunHistory {
  history: RestoredRunHistory;
  // The new CR's placement for a seed record's; undefined for a placement the tree does not hold.
  placementOf(placement: SeedPlacement | undefined): Placement | undefined;
  // The current run's number: what the seeded start opens (finds) and the state carries.
  currentRunNumber: number | null;
}

// The seed's tree under new ids for `newCrId`: numbers, nesting, `opened_by`, `gate_cycle` and
// `source` kept. Redo requests and phase rows are the source CR's, so a run's and a round's are
// not restored (a round keeps `opened_by: 'redo'` without its request), as a record's phase is not.
export function restoreRunHistory(
  seed: SeedRunHistory,
  newCrId: string,
  newId: () => string,
): RestoredSeedRunHistory {
  const ids = new Map<string, string>();
  const idOf = (old: string): string => {
    const id = ids.get(old);
    if (id === undefined) throw new Error(`Seed run history names ${old}, which it does not hold`);
    return id;
  };
  for (const row of [...seed.runs, ...seed.steps, ...seed.rounds]) ids.set(row.id, newId());
  const runs: CrRun[] = seed.runs.map((run) => ({
    id: idOf(run.id),
    changeRequestId: newCrId,
    number: run.number,
    reason: run.reason,
    redoRequestId: null,
    startedAt: new Date(run.startedAt),
    startedBy: run.startedBy,
    endedAt: run.endedAt === null ? null : new Date(run.endedAt),
    endReason: run.endReason,
    source: run.source,
  }));
  const steps: RunStep[] = seed.steps.map((step) => ({
    ...step,
    id: idOf(step.id),
    runId: idOf(step.runId),
    parentRoundId: step.parentRoundId === null ? null : idOf(step.parentRoundId),
  }));
  const rounds: StepRound[] = seed.rounds.map((round) => ({
    ...round,
    id: idOf(round.id),
    runStepId: idOf(round.runStepId),
    runId: idOf(round.runId),
    redoRequestId: null,
    phaseId: null,
    openedAt: new Date(round.openedAt),
  }));
  const current = seed.currentRunId === null ? null : idOf(seed.currentRunId);
  return {
    history: { runs, steps, rounds, currentRunId: current },
    currentRunNumber: runs.find((run) => run.id === current)?.number ?? null,
    placementOf: (placement) =>
      placement === undefined || !ids.has(placement.roundId) || !ids.has(placement.runId)
        ? undefined
        : {
            runId: idOf(placement.runId),
            roundId: idOf(placement.roundId),
            seat: { kind: placement.seatKind, key: placement.seatKey },
          },
  };
}

// The order a restore inserts in: each level's steps, then their rounds, outermost first — a
// child step names its parent round, a round its step.
export function restoreOrder(
  history: Pick<RestoredRunHistory, 'steps' | 'rounds'>,
): { steps: RunStep[]; rounds: StepRound[] }[] {
  const levels: { steps: RunStep[]; rounds: StepRound[] }[] = [];
  let parents = new Set<string | null>([null]);
  let left = [...history.steps];
  while (left.length > 0) {
    const steps = left.filter((step) => parents.has(step.parentRoundId));
    if (steps.length === 0) throw new Error('Seed run history has a step outside its tree');
    const stepIds = new Set(steps.map((step) => step.id));
    const rounds = history.rounds.filter((round) => stepIds.has(round.runStepId));
    levels.push({ steps, rounds });
    parents = new Set(rounds.map((round) => round.id));
    left = left.filter((step) => !stepIds.has(step.id));
  }
  return levels;
}

// What the database's keys would refuse, refused before anything is written (the fake has no
// keys): every run, step, round and record in one change request; a step's run its parent round's;
// a round's run its step's; a record's round in its run.
export function assertRestorable(
  rows: readonly NewActivityRecord[],
  history: RestoredRunHistory,
): void {
  const crIds = new Set([
    ...rows.map((row) => row.changeRequestId),
    ...history.runs.map((run) => run.changeRequestId),
  ]);
  if (crIds.size > 1) failRestore('it spans change requests');
  const runs = new Set(history.runs.map((run) => run.id));
  if (history.currentRunId !== null && !runs.has(history.currentRunId))
    failRestore('its current run is not one of its runs');
  const rounds = new Map(history.rounds.map((round) => [round.id, round]));
  assertTree(history, runs, rounds);
  for (const row of rows) {
    if (row.placement == null) continue;
    if (row.activityType === INTAKE_RECORD_TYPE) failRestore('it places the intake record');
    if (rounds.get(row.placement.roundId)?.runId !== row.placement.runId)
      failRestore(`a ${row.activityType} record's round is not in its run`);
  }
}

function failRestore(why: string): never {
  throw new Error(`Seed run history cannot be restored: ${why}`);
}

// A step's run is its parent round's; a round's run is its step's.
function assertTree(
  history: RestoredRunHistory,
  runs: ReadonlySet<string>,
  rounds: ReadonlyMap<string, StepRound>,
): void {
  const steps = new Map(history.steps.map((step) => [step.id, step]));
  for (const step of history.steps) {
    if (!runs.has(step.runId)) failRestore(`step ${step.stepKey} is in no run`);
    const parent = step.parentRoundId === null ? null : rounds.get(step.parentRoundId);
    if (parent === undefined || (parent !== null && parent.runId !== step.runId))
      failRestore(`step ${step.stepKey} is not nested in a round of its run`);
  }
  for (const round of history.rounds) {
    if (steps.get(round.runStepId)?.runId !== round.runId)
      failRestore(`round ${String(round.number)} is not in its step's run`);
  }
}

// ---- An old seed: placed by inference ---------------------------------------------------------

// A record of a seed captured before run history, as the inference reads it: the new CR's id for
// it, its activity type, the input the source's executor stored (its `stepKey`, `panel`) and when
// it started.
export interface UnplacedSeedRecord {
  id: string;
  activityType: string;
  inputData: Record<string, unknown> | null;
  startedAt: Date | null;
}

export interface InferredSeedRunHistory {
  history: RestoredRunHistory;
  // By the new CR's record id; a record the rule cannot place (the intake, a record with no
  // readable step key) has none.
  placements: ReadonlyMap<string, Placement>;
}

// The seat the source's executor recorded (`inputData.panel`, `panelRecordFields`), else the
// member key of the step key, else the single seat.
function seatFromInput(inputData: Record<string, unknown> | null, memberKey: string | null): Seat {
  const panel = inputData?.['panel'];
  if (panel !== null && typeof panel === 'object') {
    const role = (panel as Record<string, unknown>)['role'];
    const key = (panel as Record<string, unknown>)['key'];
    if (role === 'member' && typeof key === 'string') return { kind: 'panel_member', key };
    if (role === 'consolidator') return { kind: 'panel_consolidator', key: 'consolidator' };
  }
  return memberKey === null ? SINGLE_SEAT : { kind: 'panel_member', key: memberKey };
}

interface MutableKnownRound extends KnownRound {
  children: Record<string, MutableKnownRound[]>;
}

/**
 * The run history of an old seed's records, by the one inference rule (`infer-placement.ts`), for
 * the new CR: run `runNumber` (`source: 'inferred'`, the CR's current run), and, record by record in
 * the order they started, the step path its `inputData.stepKey` names and the round the rule
 * gives it — a new round when its gate cycle moves, the latest otherwise. The seed carries no redo
 * requests, so no round is a redo's. Phase rows are the source's: a round's `phase_id` is null.
 * The intake is never placed.
 */
export function inferSeedRunHistory(input: {
  changeRequestId: string;
  runNumber: number;
  definition: DefinitionSnapshot | null;
  records: readonly UnplacedSeedRecord[];
  newId: () => string;
  now: Date;
}): InferredSeedRunHistory {
  const ordered = input.records
    .map((record, index) => ({ record, index }))
    .toSorted(
      (a, b) =>
        (a.record.startedAt?.getTime() ?? input.now.getTime()) -
          (b.record.startedAt?.getTime() ?? input.now.getTime()) || a.index - b.index,
    )
    .map(({ record }) => record);
  const run: CrRun = {
    id: input.newId(),
    changeRequestId: input.changeRequestId,
    number: input.runNumber,
    reason: 'start',
    redoRequestId: null,
    startedAt: ordered.find((r) => r.startedAt !== null)?.startedAt ?? input.now,
    startedBy: null,
    endedAt: null,
    endReason: null,
    source: 'inferred',
  };
  const known = new Map<string, MutableKnownRound[]>();
  const steps = new Map<string, RunStep>();
  const rounds = new Map<string, StepRound>();
  const placements = new Map<string, Placement>();
  for (const record of ordered) {
    if (record.activityType === INTAKE_RECORD_TYPE) continue;
    const stepKey = record.inputData?.['stepKey'];
    const legacy =
      typeof stepKey === 'string' ? parseLegacyStepKey(stepKey, record.activityType) : null;
    if (legacy === null) continue;
    const phase = legacy.phaseNumber === null ? null : { number: legacy.phaseNumber, id: '' };
    const levels = placementLevels(input.definition, { stepId: legacy.stepId, phase })?.map(
      (level) => ({ ...level, phaseId: null }),
    );
    const top = levels?.[0];
    if (levels === undefined || top === undefined) continue;
    const at = record.startedAt ?? input.now;
    const path = inferPlacementPath({
      levels,
      cycle: legacy.cycle,
      rounds: known.get(top.stepKey) ?? [],
      redos: [],
      at,
    });
    if (pathProblem(path) !== null) continue;
    remember(known, path, at);
    const roundId = storeRows(run.id, path, at, steps, rounds, input.newId);
    placements.set(record.id, {
      runId: run.id,
      roundId,
      seat: seatFromInput(record.inputData, legacy.memberKey),
    });
  }
  return {
    history: {
      runs: [run],
      steps: [...steps.values()],
      rounds: [...rounds.values()],
      currentRunId: run.id,
    },
    placements,
  };
}

// The rounds the rule just used, so the next record reads them as stored.
function remember(
  known: Map<string, MutableKnownRound[]>,
  path: readonly RoundPathLevel[],
  at: Date,
): void {
  let parent: MutableKnownRound | null = null;
  for (const level of path) {
    let list: MutableKnownRound[];
    if (parent === null) {
      list = known.get(level.stepKey) ?? [];
      known.set(level.stepKey, list);
    } else {
      list = parent.children[level.stepKey] ?? [];
      parent.children[level.stepKey] = list;
    }
    let round = list.find((r) => r.number === level.round);
    if (round === undefined) {
      round = { number: level.round, gateCycle: level.gateCycle, openedAt: at, children: {} };
      list.push(round);
    }
    parent = round;
  }
}

// The run step and step round rows along the path (made where none is yet); the innermost round's id.
function storeRows(
  runId: string,
  path: readonly RoundPathLevel[],
  at: Date,
  steps: Map<string, RunStep>,
  rounds: Map<string, StepRound>,
  newId: () => string,
): string {
  let parentRoundId: string | null = null;
  for (const level of path) {
    const stepKey = `${parentRoundId ?? ''}|${level.stepKey}`;
    let step = steps.get(stepKey);
    if (step === undefined) {
      step = {
        id: newId(),
        runId,
        parentRoundId,
        stepKey: level.stepKey,
        phaseNumber: level.phaseNumber,
        stepIndex: level.stepIndex,
        kind: level.kind,
      };
      steps.set(stepKey, step);
    }
    const roundKey = `${step.id}|${String(level.round)}`;
    let round = rounds.get(roundKey);
    if (round === undefined) {
      round = {
        id: newId(),
        runStepId: step.id,
        runId,
        number: level.round,
        openedBy: levelOpening(level).openedBy,
        redoRequestId: null,
        gateCycle: level.gateCycle,
        phaseId: null,
        openedAt: at,
        source: 'inferred',
      };
      rounds.set(roundKey, round);
    }
    parentRoundId = round.id;
  }
  if (parentRoundId === null) throw new Error('an inferred path has no round');
  return parentRoundId;
}

// ---- The seed state's round counters ------------------------------------------------------------

/**
 * `CrState.rounds` for the run a restored (or inferred) tree makes current: one entry per round
 * path the tree holds a round for, the highest round number on it. A step past the seed's boundary
 * never ran in the seeded CR and has no round in the tree, so it has no entry: its first round in
 * the seeded run is round 1 (`first`).
 */
export function treeRoundCounters(history: RestoredRunHistory): Record<CrRoundPath, number> {
  const counters: Record<CrRoundPath, number> = {};
  if (history.currentRunId === null) return counters;
  const steps = new Map(history.steps.map((step) => [step.id, step]));
  const rounds = new Map(history.rounds.map((round) => [round.id, round]));
  for (const round of history.rounds) {
    if (round.runId !== history.currentRunId) continue;
    const key = pathKeyOf(stepChain(round, steps, rounds));
    if (key === null) continue;
    // eslint-disable-next-line security/detect-object-injection -- a round path built by roundPathKey
    counters[key] = Math.max(counters[key] ?? 0, round.number);
  }
  return counters;
}

// The steps a round's step nests in, outermost first, down to its own.
function stepChain(
  round: StepRound,
  steps: ReadonlyMap<string, RunStep>,
  rounds: ReadonlyMap<string, StepRound>,
): RunStep[] {
  const chain: RunStep[] = [];
  for (let step = steps.get(round.runStepId); step !== undefined; ) {
    chain.unshift(step);
    const parent = step.parentRoundId === null ? undefined : rounds.get(step.parentRoundId);
    step = parent === undefined ? undefined : steps.get(parent.runStepId);
  }
  return chain;
}

function pathKeyOf(chain: readonly RunStep[]): CrRoundPath | null {
  const [top, phase, phaseStep] = chain;
  if (top === undefined) return null;
  return roundPathKey({
    stepId: top.stepKey,
    ...(phase?.phaseNumber != null && { phaseNumber: phase.phaseNumber }),
    ...(phaseStep !== undefined && { phaseStepId: phaseStep.stepKey }),
  });
}
