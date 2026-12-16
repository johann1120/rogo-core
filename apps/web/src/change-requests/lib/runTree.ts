// The records of one WORKFLOW STEP in the change request's CURRENT RUN, per round, with seats
// (_plans/activity-data-model.md, 5.3) — the one place the web answers "what did this step do".
//
// The snapshot's run tree (5.4: runs → steps → rounds → child steps → records, by id) says which
// step and round a record ran in. A step is found by its workflow step id in the current run —
// a change-request step at the top, a phase's step under implementation's `phase-<n>` — never by
// activity type, so the developer of phase 1, of phase 2 and the final review's fixer are three
// steps, and a gate's producer, checks and reviewer are seats of one gate round.
//
// Where the snapshot has no tree to read — an api from before it, a change request that never had
// a run, or a record of the current run no round holds yet (the backfill has not run) — the answer
// is today's: the step's scope (the change request's records, or its phase's), which every
// per-type reader then filters by activity type as it always did. A change request with runs and
// none current (a draft after a stranded reset) reads the same way over the records no run holds
// only: every run is over, so none of their records is the current run's. The intake is outside
// runs: its step is always its scope.
//
// A record the live feed added after the snapshot (`cr.activity.started`) is in no tree yet; it
// belongs to the step the projection says is running in its scope, else to every step of that
// scope that runs its activity type — until the refetch places it.

import { isOutsideRunActivity } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { cycleOf } from './recordCycle';
import type {
  ActivityRecordRow,
  CostRollup,
  CrSnapshot,
  PlacementSource,
  RecordSeat,
  RoundOpenedBy,
  RunNode,
  RunStepNode,
  StepRoundNode,
  WorkflowStepRow,
} from './snapshotTypes';

/** What the reader reads of a snapshot; a whole `CrSnapshot` is one. */
export type RunTreeSource = Pick<CrSnapshot, 'crActivityRecords' | 'phases'> &
  Partial<Pick<CrSnapshot, 'runs' | 'currentRunId' | 'unplaced' | 'earlierRecords' | 'projection'>>;

/** One record in its round, with the seat it held there. */
export interface SeatedRecord {
  readonly record: ActivityRecordRow;
  readonly seat: RecordSeat;
}

/** One round of a workflow step in the current run. */
export interface StepRoundRecords {
  // The stored round's id; null for a round the fallback grouped (by gate cycle) or a live record
  // opened before the refetch placed it.
  readonly id: string | null;
  // 1, 2, … across the step's rounds in the current run.
  readonly number: number;
  // The gate's budget counter in this round; null outside a gate.
  readonly gateCycle: number | null;
  // Why the round opened; null where the fallback grouped it.
  readonly openedBy: RoundOpenedBy | null;
  readonly phaseId: string | null;
  // How the round was placed (the workflow, inferred, the backfill); null where the fallback
  // grouped it or a live record opened it.
  readonly source: PlacementSource | null;
  // The redo request that opened it (`openedBy: 'redo'` with a request); null otherwise.
  readonly redoRequestId: string | null;
  // What the round's records cost; null where the tree did not serve the round.
  readonly cost: CostRollup | null;
  // In creation order.
  readonly records: readonly SeatedRecord[];
}

/** The run a change request's page shows, and whether it is the one that shipped. */
export interface ShownRun {
  readonly run: RunNode;
  // True for the latest run holding a completed `cr_closer` with a PR; false for a current run
  // still going (or ended without a PR) and for a draft's latest run.
  readonly shipped: boolean;
}

/** Where an upstream dependency is read as of: a round's run, scope and moment. */
export interface UpstreamAt {
  // The scope the upstream record ran in: the change request's (null) or a phase's (the round's
  // `phaseId` — a re-plan keeps the phase number, not the phase).
  readonly phaseId: string | null;
  // Only records created before this: a record of the round shown (by id), or a moment (ISO).
  // Omitted: the newest of the run.
  readonly before?: { readonly recordId: string } | { readonly at: string } | undefined;
  // The run to read; omitted or null: the current run (the fallback's scope when none).
  readonly runId?: string | null | undefined;
}

/** The records of one workflow step in the current run. */
export interface WorkflowStepRecords {
  // `run_tree`: read from the stored run · step · round; `fallback`: the step's scope, as before.
  readonly source: 'run_tree' | 'fallback';
  readonly rounds: readonly StepRoundRecords[];
  // Every record of the step, creation order, panel members in — what the per-type readers
  // (`latestRecordFor`, `stepRecords`, `panelGroupsFor`, …) take.
  readonly records: readonly ActivityRecordRow[];
  // The current run's records of the step's scope (the change request's, or its phase's): what a
  // step reads of the steps around it — the level its gate's source published, the design a
  // revise started from.
  readonly scope: readonly ActivityRecordRow[];
  /** The round a record ran in, or undefined when it is not one of the step's. */
  roundOf(recordId: string): StepRoundRecords | undefined;
}

/** A step's records, or a plain list of records — what the step readers accept. */
export type StepRecordsInput = readonly ActivityRecordRow[] | WorkflowStepRecords;

export function recordsOf(input: StepRecordsInput): readonly ActivityRecordRow[] {
  return 'rounds' in input ? input.records : input;
}

export interface RunTreeReader {
  // Whether answers come from the stored tree (false: today's scope answers).
  readonly placed: boolean;
  /**
   * A workflow step's records in a run — the current run unless `runId` names another:
   * `phaseId` null for a change-request step. An earlier run's records come from the snapshot's
   * `earlierRecords` and scopes; only the current run's step takes live records.
   */
  step(step: WorkflowStepRow, phaseId: string | null, runId?: string | null): WorkflowStepRecords;
  /** Every run, newest first, each with its cost; empty where the tree cannot be read. */
  runs(): readonly RunNode[];
  /**
   * The run shown: the latest that shipped (a completed `cr_closer` with a PR URL), else the
   * current run, else the latest run (a draft after a stranded reset); null without a tree.
   */
  shownRun(): ShownRun | null;
  /**
   * The upstream record a round read: the newest record of `activityType` in the run and scope
   * created before the round shown, panel members left out. Without a tree, the scope's order.
   */
  upstreamOf(activityType: string, at: UpstreamAt): ActivityRecordRow | undefined;
  /**
   * The current run's records of a scope — the change request's (`null`), one phase's, or every
   * scope (`undefined`, the change request's first) — in creation order. For a reader that asks
   * "the latest delivery of X in this run" across the steps that ran X.
   */
  currentRunRecords(phaseId?: string | null): readonly ActivityRecordRow[];
  /**
   * The records of the run step that holds a record — every round of that workflow step in the
   * current run — or null when the tree does not place it (the fallback, an earlier run's record,
   * a record newer than the snapshot). For a reader holding a record and asking about its step.
   */
  stepOfRecord(recordId: string): WorkflowStepRecords | null;
  /** The workflow step id (a phase step's own id) of the run step that holds a record; null as above. */
  stepIdOfRecord(recordId: string): string | null;
  /** The round a record of the current run was placed in (`cycleOf(record, reader)`). */
  roundOf(
    recordId: string,
  ): { readonly id: string | null; readonly gateCycle: number | null } | undefined;
}

/**
 * The shown step's workflow step: the one a node names (a step's node, a gate's seat row
 * `<node>--<type>`, a panel row `<node>~…`, a phase step's `phase-<phaseId>-<stepId>`), else the
 * one in the scope's table that ran the activity type last in the current run, else the only one
 * that runs it. Null when no step of the scope runs it.
 */
export function shownWorkflowStep(
  snapshot: Pick<CrSnapshot, 'workflowDefinition' | 'phaseWorkflowDefinition'> & RunTreeSource,
  shown: {
    readonly activityType: string;
    readonly phaseId: string | null;
    readonly nodeId?: string | null | undefined;
  },
  reader: RunTreeReader = runTreeReader(snapshot),
): WorkflowStepRow | null {
  const table =
    shown.phaseId === null
      ? snapshot.workflowDefinition.steps
      : snapshot.phaseWorkflowDefinition.steps;
  const runsIt = table.filter((s) => typesOf(s).includes(shown.activityType));
  const named = stepIdOfNode(shown.nodeId ?? null, shown.phaseId);
  const byNode = runsIt.find((s) => s.id === named);
  if (byNode !== undefined) return byNode;
  if (runsIt.length <= 1) return runsIt[0] ?? null;
  const latest = reader
    .currentRunRecords(shown.phaseId)
    .findLast((r) => r.activityType === shown.activityType);
  const holder =
    latest === undefined
      ? undefined
      : runsIt.findLast((s) =>
          reader.step(s, shown.phaseId).records.some((r) => r.id === latest.id),
        );
  return holder ?? runsIt[0] ?? null;
}

// The workflow step id a node id names, in a scope (see `stepMeta.ts` for the node ids).
function stepIdOfNode(nodeId: string | null, phaseId: string | null): string | null {
  if (nodeId === null) return null;
  let id = nodeId.split('~')[0] ?? nodeId;
  if (phaseId !== null) {
    const prefix = `phase-${phaseId}-`;
    if (!id.startsWith(prefix)) return null;
    id = id.slice(prefix.length);
  }
  return id.split('--')[0] ?? id;
}

function isPlacedStep(input: StepRecordsInput): input is WorkflowStepRecords {
  return 'rounds' in input && input.source === 'run_tree';
}

/**
 * The records of a gate's round at gate cycle `cycle`. Read from a step the tree placed: the
 * latest of its rounds at that gate cycle (a redo resets the gate cycle, so a later round can
 * share one with an earlier; the later is the gate's). Otherwise every record told that cycle.
 * Panel members in.
 */
export function recordsAtCycle(
  input: StepRecordsInput,
  cycle: number,
): readonly ActivityRecordRow[] {
  if (isPlacedStep(input)) {
    const round = input.rounds.findLast((r) => r.gateCycle === cycle);
    return round === undefined ? [] : round.records.map((s) => s.record);
  }
  return recordsOf(input).filter((r) => cycleOf(r) === cycle);
}

/**
 * The gate cycle a step is on over some activity types: from a placed step, the gate cycle of its
 * latest round holding one of them; otherwise the highest cycle their records were told. Null
 * when none names one.
 */
export function latestCycleOf(input: StepRecordsInput, types: ReadonlySet<string>): number | null {
  if (isPlacedStep(input)) {
    return (
      input.rounds.findLast((r) => r.records.some((s) => types.has(s.record.activityType)))
        ?.gateCycle ?? null
    );
  }
  let highest: number | null = null;
  for (const r of recordsOf(input)) {
    if (!types.has(r.activityType)) continue;
    const cycle = cycleOf(r);
    if (cycle !== null && (highest === null || cycle > highest)) highest = cycle;
  }
  return highest;
}

const INTAKE = 'request_intake';

// No round outside the tree.
function noRound(): undefined {
  return;
}

// The intake's child step (`stepMeta.isRequestIntakeStep`, which imports this module).
function isIntakeStep(step: WorkflowStepRow): boolean {
  return step.kind === 'child_workflow' && step.config.workflowKind === INTAKE;
}

// A seat for a record the tree does not seat: the panel role it was told (`inputData.panel`, read
// here rather than through `panel.ts`, which reads this module), else a single agent.
function seatOf(record: ActivityRecordRow): RecordSeat {
  const panel = record.inputData?.['panel'];
  const role = isRecord(panel) ? panel['role'] : undefined;
  if (role === 'consolidator') return { kind: 'panel_consolidator', key: 'consolidator' };
  if (role === 'member') {
    const key = isRecord(panel) ? panel['key'] : undefined;
    return { kind: 'panel_member', key: typeof key === 'string' && key !== '' ? key : record.id };
  }
  return { kind: 'single', key: 'main' };
}

// The activity types a step runs, by its definition (a gate: its producer and its validators).
function typesOf(step: WorkflowStepRow): readonly string[] {
  if (step.kind === 'activity') return [step.activityType];
  if (step.kind === 'gate_cycle') {
    return [step.config.producerActivityType, ...step.config.validatorActivityTypes];
  }
  return [];
}

function currentRunOf(source: RunTreeSource): RunNode | null {
  if (source.runs === undefined || source.currentRunId == null) return null;
  return source.runs.find((run) => run.id === source.currentRunId) ?? null;
}

// Every record id a run holds, child steps included.
function idsOfSteps(steps: readonly RunStepNode[], into: Set<string>): Set<string> {
  for (const step of steps) {
    for (const round of step.rounds) {
      for (const ref of round.records) into.add(ref.id);
      idsOfSteps(round.childSteps, into);
    }
  }
  return into;
}

// A round may hold a phase's or a phase step's record only when it ran for that phase, or names
// none (an inferred round from before phase ids were kept).
function forPhase(round: StepRoundNode, phaseId: string): boolean {
  return round.phaseId === null || round.phaseId === phaseId;
}

// The stored rounds of a workflow step in the run, outermost round order first.
function storedRounds(
  run: RunNode,
  step: WorkflowStepRow,
  phaseId: string | null,
  phaseNumber: number | null,
): StepRoundNode[] {
  if (phaseId === null) {
    return run.steps
      .filter((s) => s.stepKey === step.id && s.phaseNumber === null)
      .flatMap((s) => s.rounds);
  }
  if (phaseNumber === null) return [];
  const phaseSteps = run.steps.flatMap((top) =>
    top.rounds.flatMap((round) =>
      round.childSteps.filter((c) => c.kind === 'phase' && c.phaseNumber === phaseNumber),
    ),
  );
  return phaseSteps.flatMap((phaseStep) =>
    phaseStep.rounds
      .filter((round) => forPhase(round, phaseId))
      .flatMap((round) => round.childSteps.filter((c) => c.stepKey === step.id))
      .flatMap((s) => s.rounds.filter((round) => forPhase(round, phaseId))),
  );
}

function stepRecordsOf(
  rounds: readonly StepRoundRecords[],
  scope: readonly ActivityRecordRow[],
): WorkflowStepRecords {
  const byRecord = new Map<string, StepRoundRecords>();
  for (const round of rounds) for (const r of round.records) byRecord.set(r.record.id, round);
  const records = rounds.flatMap((round) => round.records.map((r) => r.record));
  return { source: 'run_tree', rounds, records, scope, roundOf: (id) => byRecord.get(id) };
}

// Today's answer: the scope's records as they are; rounds grouped by the told gate cycle over the
// records of the types the step runs.
function fallbackStep(
  scope: readonly ActivityRecordRow[],
  step: WorkflowStepRow | null,
  phaseId: string | null,
): WorkflowStepRecords {
  const types = step === null ? null : new Set(typesOf(step));
  const rounds: { gateCycle: number | null; records: SeatedRecord[] }[] = [];
  for (const record of scope) {
    if (types !== null && !types.has(record.activityType)) continue;
    const gateCycle = cycleOf(record);
    // A record outside a gate joins the latest round; a gate's joins its cycle's.
    let round = gateCycle === null ? rounds.at(-1) : rounds.find((r) => r.gateCycle === gateCycle);
    if (round === undefined) {
      round = { gateCycle, records: [] };
      rounds.push(round);
    }
    round.records.push({ record, seat: seatOf(record) });
  }
  const numbered = rounds.map((r, i) => ({
    id: null,
    number: i + 1,
    gateCycle: r.gateCycle,
    openedBy: null,
    phaseId,
    source: null,
    redoRequestId: null,
    cost: null,
    records: r.records,
  }));
  const byRecord = new Map<string, StepRoundRecords>();
  for (const round of numbered) for (const r of round.records) byRecord.set(r.record.id, round);
  // `records` is the whole scope, unfiltered: the per-type readers read it exactly as before.
  return {
    source: 'fallback',
    rounds: numbered,
    records: [...scope],
    scope,
    roundOf: (id) => byRecord.get(id),
  };
}

// The step the projection says is running in a scope, by its workflow step id; null when the
// position is in another scope or nowhere.
function liveStepIdIn(source: RunTreeSource, phaseId: string | null): string | null {
  const position = source.projection?.state.position;
  if (position === undefined) return null;
  if (position.phaseId !== phaseId) return null;
  const key = phaseId === null ? position.crStepKey : position.phaseStepKey;
  return key === null ? null : key.slice(key.indexOf('/') + 1);
}

const readers = new WeakMap<RunTreeSource, RunTreeReader>();

/**
 * The reader over one snapshot, kept per snapshot object (a snapshot is replaced, never changed,
 * so every reader of one render shares one).
 */
export function runTreeReader(source: RunTreeSource): RunTreeReader {
  const kept = readers.get(source);
  if (kept !== undefined) return kept;
  const reader = buildReader(source);
  readers.set(source, reader);
  return reader;
}

// One reader's answers, kept: a snapshot's answers never change, and a stable list keeps a memo
// keyed on it (`useCrHighLevelDesign`) from recomputing every render.
function kept<K, V>(answer: (key: K) => V, keyOf: (key: K) => string): (key: K) => V {
  const answers = new Map<string, V>();
  return (key) => {
    const id = keyOf(key);
    const known = answers.get(id);
    if (known !== undefined) return known;
    const value = answer(key);
    answers.set(id, value);
    return value;
  };
}

const scopeKey = (phaseId: string | null | undefined): string =>
  phaseId === undefined ? '*' : (phaseId ?? '');

function buildReader(source: RunTreeSource): RunTreeReader {
  const reader = buildUncachedReader(source);
  const step = kept(
    ([s, phaseId, runId]: readonly [WorkflowStepRow, string | null, string | null]) =>
      reader.step(s, phaseId, runId),
    ([s, phaseId, runId]) => `${s.id}|${phaseId ?? ''}|${runId ?? ''}`,
  );
  const runs = reader.runs();
  const shown = reader.shownRun();
  const earlier = new Set(runs.filter((r) => r.id !== source.currentRunId).map((r) => r.id));
  return {
    ...reader,
    // The current run's id, a run the tree does not list and none read the same step: one answer.
    step: (s, phaseId, runId) =>
      step([s, phaseId, earlier.has(runId ?? '') ? (runId ?? null) : null] as const),
    currentRunRecords: kept((phaseId) => reader.currentRunRecords(phaseId), scopeKey),
    runs: () => runs,
    shownRun: () => shown,
  };
}

// The records some run holds — any run's tree, or a record that names a run no round of which holds
// it — for a snapshot with runs and none current; null otherwise (nothing to leave out).
function endedRunIds(source: RunTreeSource): ReadonlySet<string> | null {
  if (source.runs === undefined || source.runs.length === 0 || source.currentRunId != null) {
    return null;
  }
  const ran = idsOfSteps(
    source.runs.flatMap((r) => r.steps),
    new Set<string>(),
  );
  for (const r of source.unplaced ?? []) if (r.runId !== null) ran.add(r.id);
  return ran;
}

// A run's round, read: its records' full rows (where the snapshot has them) with their seats.
function roundRecords(
  round: StepRoundNode,
  number: number,
  phaseId: string | null,
  rows: ReadonlyMap<string, ActivityRecordRow>,
): StepRoundRecords {
  return {
    id: round.id,
    number,
    gateCycle: round.gateCycle,
    openedBy: round.openedBy,
    phaseId,
    source: round.source,
    redoRequestId: round.redoRequestId,
    cost: round.cost,
    records: round.records.flatMap((ref) => {
      const record = rows.get(ref.id);
      return record === undefined ? [] : [{ record, seat: ref.seat ?? seatOf(record) }];
    }),
  };
}

// The phase number a phase id ran under in a run: a phase round of the run naming it.
function phaseNumberInRun(run: RunNode, phaseId: string): number | null {
  const find = (steps: readonly RunStepNode[]): number | null => {
    for (const node of steps) {
      for (const round of node.rounds) {
        if (node.kind === 'phase' && round.phaseId === phaseId) return node.phaseNumber;
        const inner = find(round.childSteps);
        if (inner !== null) return inner;
      }
    }
    return null;
  };
  return find(run.steps);
}

const DONE = new Set(['success', 'completed']);

// A `cr_closer` that opened (or found) the pull request.
function shippedBy(record: ActivityRecordRow | undefined): boolean {
  if (record?.activityType !== 'cr_closer' || !DONE.has(record.status)) return false;
  const url = record.outputData?.['prUrl'];
  return typeof url === 'string' && url !== '';
}

function isPanelMember(record: ActivityRecordRow): boolean {
  const panel = record.inputData?.['panel'];
  return isRecord(panel) && panel['role'] === 'member';
}

function buildUncachedReader(source: RunTreeSource): RunTreeReader {
  const ended = endedRunIds(source);
  const allOf = (phaseId: string | null): readonly ActivityRecordRow[] =>
    phaseId === null
      ? source.crActivityRecords
      : (source.phases.find((p) => p.phase.id === phaseId)?.activityRecords ?? []);
  // A stranded reset's draft: no run's record is the current run's; the records outside runs (the
  // intake, the base run — `OUTSIDE_RUN_ACTIVITY_TYPES`) always stay.
  const scopeOf = (phaseId: string | null): readonly ActivityRecordRow[] =>
    ended === null
      ? allOf(phaseId)
      : allOf(phaseId).filter((r) => isOutsideRunActivity(r.activityType) || !ended.has(r.id));
  const run = currentRunOf(source);
  const runIds = run === null ? new Set<string>() : idsOfSteps(run.steps, new Set());
  // A record of the current run that no round holds: the tree cannot answer for its step.
  const unplacedHere = (source.unplaced ?? []).some(
    (r) => !isOutsideRunActivity(r.activityType) && (r.runId === null || r.runId === run?.id),
  );
  const placed = run !== null && !unplacedHere;

  // Every record's full row, by id: the current scopes over the earlier entries.
  const rows = new Map<string, ActivityRecordRow>();
  for (const r of source.earlierRecords ?? []) rows.set(r.id, r);
  for (const p of source.phases) for (const r of p.activityRecords) rows.set(r.id, r);
  for (const r of source.crActivityRecords) rows.set(r.id, r);
  // When each record was created, as the tree tells it (else when it started).
  const createdAt = new Map<string, string>();
  const indexRefs = (steps: readonly RunStepNode[]): void => {
    for (const node of steps) {
      for (const r of node.rounds) {
        for (const ref of r.records) createdAt.set(ref.id, ref.createdAt);
        indexRefs(r.childSteps);
      }
    }
  };
  for (const r of source.runs ?? []) indexRefs(r.steps);
  for (const r of source.unplaced ?? []) createdAt.set(r.id, r.createdAt);
  const createdOf = (record: ActivityRecordRow): string =>
    createdAt.get(record.id) ?? record.startedAt ?? '';

  // The runs, newest first — readable only where no record of the current run is unplaced.
  const treeReadable = (source.runs?.length ?? 0) > 0 && !unplacedHere;
  const runs: readonly RunNode[] = treeReadable
    ? (source.runs ?? []).toSorted((a, b) => b.number - a.number)
    : [];
  const heldBy = new Map<string, ReadonlySet<string>>();
  const idsOfRun = (r: RunNode): ReadonlySet<string> => {
    const known = heldBy.get(r.id);
    if (known !== undefined) return known;
    const ids = idsOfSteps(r.steps, new Set());
    for (const u of source.unplaced ?? []) if (u.runId === r.id) ids.add(u.id);
    heldBy.set(r.id, ids);
    return ids;
  };
  const shipped = runs.find((r) => [...idsOfRun(r)].some((id) => shippedBy(rows.get(id))));
  const latest = runs.find((r) => r.id === run?.id) ?? runs[0];
  let shown: ShownRun | null = null;
  if (shipped !== undefined) shown = { run: shipped, shipped: true };
  else if (latest !== undefined) shown = { run: latest, shipped: false };

  const phaseNumberOf = (phaseId: string): number | null =>
    source.phases.find((p) => p.phase.id === phaseId)?.phase.phaseNumber ??
    source.projection?.state.phases.find((p) => p.id === phaseId)?.number ??
    null;

  // An earlier run's records of a scope (its own and those outside runs every run reads), creation order.
  const earlierScope = (r: RunNode, phaseId: string | null): ActivityRecordRow[] => {
    const ids = idsOfRun(r);
    return [...rows.values()]
      .filter(
        (x) =>
          (x.phaseId ?? null) === phaseId &&
          (ids.has(x.id) || isOutsideRunActivity(x.activityType)),
      )
      .toSorted((a, b) => createdOf(a).localeCompare(createdOf(b)));
  };
  const earlierStep = (r: RunNode, s: WorkflowStepRow, phaseId: string | null) => {
    const scope = earlierScope(r, phaseId);
    if (isIntakeStep(s)) return fallbackStep(scope, null, phaseId);
    const phaseNumber =
      phaseId === null ? null : (phaseNumberInRun(r, phaseId) ?? phaseNumberOf(phaseId));
    const rounds = storedRounds(r, s, phaseId, phaseNumber).map((round, i) =>
      roundRecords(round, i + 1, round.phaseId ?? phaseId, rows),
    );
    return stepRecordsOf(rounds, scope);
  };
  const runNamed = (runId: string | null | undefined): RunNode | null =>
    runId == null || runId === run?.id || !treeReadable
      ? null
      : (runs.find((r) => r.id === runId) ?? null);

  const cutAt = (list: readonly ActivityRecordRow[], moment: string): number => {
    const at = list.findIndex((r) => createdOf(r) >= moment);
    return at === -1 ? list.length : at;
  };

  // The newest of a type in some records, before a record or a moment, panel members out.
  const newestBefore = (
    records: readonly ActivityRecordRow[],
    activityType: string,
    before: UpstreamAt['before'],
    ordered: boolean,
  ): ActivityRecordRow | undefined => {
    const list = ordered
      ? records
      : records.toSorted((a, b) => createdOf(a).localeCompare(createdOf(b)));
    let until = list.length;
    if (before !== undefined && 'recordId' in before) {
      const at = list.findIndex((r) => r.id === before.recordId);
      if (at === -1) {
        // The round's record is in another scope: cut at the moment it was created.
        const anchor = rows.get(before.recordId);
        const moment = anchor === undefined ? createdAt.get(before.recordId) : createdOf(anchor);
        if (moment !== undefined) until = cutAt(list, moment);
      } else {
        until = at;
      }
    } else if (before !== undefined) {
      until = cutAt(list, before.at);
    }
    return list
      .slice(0, until)
      .findLast((r) => r.activityType === activityType && !isPanelMember(r));
  };

  const common = {
    runs: () => runs,
    shownRun: () => shown,
  };

  if (!placed) {
    const currentRunRecords = (phaseId?: string | null): readonly ActivityRecordRow[] =>
      phaseId === undefined
        ? [scopeOf(null), ...source.phases.map((p) => scopeOf(p.phase.id))].flat()
        : scopeOf(phaseId);
    return {
      ...common,
      placed,
      stepOfRecord: () => null,
      stepIdOfRecord: () => null,
      roundOf: noRound,
      step: (step, phaseId, runId) => {
        const other = runNamed(runId);
        if (other !== null) return earlierStep(other, step, phaseId);
        return isIntakeStep(step)
          ? fallbackStep(scopeOf(phaseId), null, phaseId)
          : fallbackStep(scopeOf(phaseId), step, phaseId);
      },
      currentRunRecords,
      // Today's answer: the scope as it is ordered.
      upstreamOf: (activityType, at) => {
        const other = runNamed(at.runId);
        return other === null
          ? newestBefore(currentRunRecords(at.phaseId), activityType, at.before, true)
          : newestBefore(earlierScope(other, at.phaseId), activityType, at.before, true);
      },
    };
  }

  // Every id any run or the unplaced list names: a record outside it is newer than the snapshot.
  const known = idsOfSteps(
    (source.runs ?? []).flatMap((r) => r.steps),
    new Set((source.unplaced ?? []).map((r) => r.id)),
  );
  const liveOnly = (phaseId: string | null) => scopeOf(phaseId).filter((r) => !known.has(r.id));

  const currentRunRecords = (phaseId?: string | null): readonly ActivityRecordRow[] => {
    const scope =
      phaseId === undefined
        ? [...source.crActivityRecords, ...source.phases.flatMap((p) => p.activityRecords)]
        : scopeOf(phaseId);
    // The records outside runs stay (the intake, the base run): every run reads them.
    return scope.filter(
      (r) => runIds.has(r.id) || !known.has(r.id) || isOutsideRunActivity(r.activityType),
    );
  };

  const step = (
    s: WorkflowStepRow,
    phaseId: string | null,
    runId?: string | null,
  ): WorkflowStepRecords => {
    const other = runNamed(runId);
    if (other !== null) return earlierStep(other, s, phaseId);
    if (isIntakeStep(s)) return fallbackStep(scopeOf(phaseId), null, phaseId);
    const stored = storedRounds(run, s, phaseId, phaseId === null ? null : phaseNumberOf(phaseId));
    const rounds: StepRoundRecords[] = stored.map((round, i) =>
      roundRecords(round, i + 1, round.phaseId ?? phaseId, rows),
    );
    // The live feed's records the tree does not hold yet.
    const liveStep = liveStepIdIn(source, phaseId);
    const types = new Set(typesOf(s));
    for (const record of liveOnly(phaseId)) {
      const mine = liveStep === null ? types.has(record.activityType) : liveStep === s.id;
      if (!mine) continue;
      const gateCycle = cycleOf(record);
      const last = rounds.at(-1);
      const seated = { record, seat: seatOf(record) };
      if (last !== undefined && (gateCycle === null || last.gateCycle === gateCycle)) {
        rounds[rounds.length - 1] = { ...last, records: [...last.records, seated] };
      } else {
        rounds.push({
          id: null,
          number: rounds.length + 1,
          gateCycle,
          openedBy: null,
          phaseId,
          source: null,
          redoRequestId: null,
          cost: null,
          records: [seated],
        });
      }
    }
    return stepRecordsOf(rounds, currentRunRecords(phaseId));
  };

  // The current run's placed rounds and run steps, by record.
  const roundByRecord = new Map<string, StepRoundNode>();
  const nodeByRecord = new Map<string, RunStepNode>();
  const index = (steps: readonly RunStepNode[]): void => {
    for (const node of steps) {
      for (const r of node.rounds) {
        for (const ref of r.records) {
          roundByRecord.set(ref.id, r);
          nodeByRecord.set(ref.id, node);
        }
        index(r.childSteps);
      }
    }
  };
  index(run.steps);
  const stepOfRecord = (recordId: string): WorkflowStepRecords | null => {
    const node = nodeByRecord.get(recordId);
    if (node === undefined) return null;
    return stepRecordsOf(
      node.rounds.map((round, i) => roundRecords(round, i + 1, round.phaseId, rows)),
      currentRunRecords(rows.get(recordId)?.phaseId ?? null),
    );
  };

  return {
    ...common,
    placed,
    step,
    currentRunRecords,
    stepOfRecord,
    stepIdOfRecord: (id) => nodeByRecord.get(id)?.stepKey ?? null,
    roundOf: (id) => roundByRecord.get(id),
    upstreamOf: (activityType, at) => {
      const other = runNamed(at.runId);
      return other === null
        ? newestBefore(currentRunRecords(at.phaseId), activityType, at.before, false)
        : newestBefore(earlierScope(other, at.phaseId), activityType, at.before, true);
    },
  };
}

/** One step's records in the current run — `runTreeReader(source).step(step, phaseId)`. */
export function workflowStepRecords(
  source: RunTreeSource,
  step: WorkflowStepRow,
  phaseId: string | null,
): WorkflowStepRecords {
  return runTreeReader(source).step(step, phaseId);
}
