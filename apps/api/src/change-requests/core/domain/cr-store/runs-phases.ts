// The rules of the run history (`doc.runs`, `doc.currentRunId`, one-cr-store 6.1) and of the
// implementation phases (`doc.phases`, 6.2), registered in `apply.ts` beside the others. Each is
// pure and refuses with `CrChangeRefusedError`.
//
// What the folded tables' constraints said, each now one of these rules (and a case of the CR
// store's contract, `test/port-contracts/CrStore.contract.ts`, "run history" and "phases"):
//   - `cr_runs` (change_request_id, number) unique, one `start` run per change request
//     (`cr_runs_one_start_per_cr`), one run per redo request — `runOpened`;
//   - `change_requests (current_run_id, id) → cr_runs (id, change_request_id)` — the current run
//     is always one of the document's runs: `runOpened` sets it to the run it adds, `runEnded`
//     clears it;
//   - `run_steps (parent_round_id, run_id) → step_rounds (id, run_id)` and `step_rounds
//     (run_step_id, run_id) → run_steps (id, run_id)`, a step or round in another run — a round is
//     nested in its step and a step in its run, and `runPlaced` only nests a level in the round of
//     the level above it;
//   - `run_steps` (run_id, parent_round_id, step_key) unique NULLS NOT DISTINCT and `step_rounds`
//     (run_step_id, number) unique — `runPlaced` finds an existing one before it makes one, and
//     refuses an id already taken;
//   - `step_rounds.phase_id → implementation_phases` — `runPlaced` refuses a round for a phase the
//     document does not hold; `step_rounds.redo_request_id → redo_requests` — it refuses a round a
//     redo opened naming a redo the document does not hold (`doc.redos`);
//   - `implementation_phases (run_id, change_request_id) → cr_runs` — `phaseCreated` refuses a run
//     the document does not hold; (change_request_id, phase_number, generation) unique —
//     `phaseCreated` takes only the next generation of its number;
//   - `phase_changes.phase_id → implementation_phases` (cascade) — a phase's changes are nested in
//     it.
// `activity_records (run_id, change_request_id) → cr_runs`, `(round_id, run_id) → step_rounds` and
// `activity_records.phase_id → implementation_phases` are the attempt's own: `attempts.start`
// checks them against the document (`attemptStartProblem`, attempt.ts).

import type { CrView, CrViewPhase, CrViewRound, CrViewRun, CrViewRunStep } from '@rogo/api-schemas';

import { pathProblem } from '../run-history.js';
import type { CrChange } from './changes.js';
import { CrChangeRefusedError, type CrDocument } from './document.js';

type Change<K extends CrChange['kind']> = Extract<CrChange, { kind: K }>;

function next(doc: CrDocument, view: CrView): CrDocument {
  return { view, generation: doc.generation };
}

// ---- Run history --------------------------------------------------------------------------------

export function runOpened(doc: CrDocument, change: Change<'runOpened'>): CrDocument {
  const runs = doc.view.runs ?? [];
  const { run } = change;
  const refuse = (why: string): never => {
    throw new CrChangeRefusedError(change.kind, why);
  };
  if (runs.some((one) => one.id === run.id)) refuse(`run ${run.id} exists`);
  const number = runs.reduce((max, one) => Math.max(max, one.number), 0) + 1;
  if (run.number !== number)
    refuse(`run ${String(run.number)} is not the next (${String(number)})`);
  if (run.reason === 'start' && runs.some((one) => one.reason === 'start')) {
    refuse('the change request has a start run');
  }
  if (run.redoRequestId !== null && runs.some((one) => one.redoRequestId === run.redoRequestId)) {
    refuse(`redo request ${run.redoRequestId} has a run`);
  }
  const open = runs.filter((one) => one.endedAt === null);
  if (change.ends === null ? open.length > 0 : open.some((one) => one.id !== change.ends?.runId)) {
    refuse('another run is open');
  }
  if (change.ends !== null && !open.some((one) => one.id === change.ends?.runId)) {
    refuse(`run ${change.ends.runId} is not open`);
  }
  const ended = runs.map(
    (one): CrViewRun =>
      one.id === change.ends?.runId
        ? { ...one, endedAt: change.ends.at, endReason: 'restarted' }
        : one,
  );
  return next(doc, { ...doc.view, runs: [...ended, run], currentRunId: run.id });
}

export function runEnded(doc: CrDocument, change: Change<'runEnded'>): CrDocument {
  const runs = doc.view.runs ?? [];
  if (change.runId !== null) {
    const run = runs.find((one) => one.id === change.runId);
    if (run?.endedAt !== null) {
      throw new CrChangeRefusedError(change.kind, `run ${change.runId} is not open`);
    }
  }
  return next(doc, {
    ...doc.view,
    runs: runs.map(
      (one): CrViewRun =>
        one.id === change.runId ? { ...one, endedAt: change.at, endReason: change.reason } : one,
    ),
    currentRunId: null,
  });
}

// Every step and round id the document's runs hold.
function runIdsOf(runs: readonly CrViewRun[]): Set<string> {
  const ids = new Set<string>();
  for (const run of runs) {
    ids.add(run.id);
    for (const step of run.steps) {
      ids.add(step.id);
      for (const round of step.rounds) ids.add(round.id);
    }
  }
  return ids;
}

// What one placement works on: the phases and the redos the document holds, every id its runs use,
// the run's steps (copied, so the document is not touched until the rule returns), and its refusal.
interface Placing {
  readonly phases: ReadonlySet<string>;
  readonly redos: ReadonlySet<string>;
  readonly taken: Set<string>;
  readonly steps: CrViewRunStep[];
  readonly change: Change<'runPlaced'>;
  readonly refuse: (why: string) => never;
}
type PlacedLevel = Change<'runPlaced'>['levels'][number];

// The level's step in its parent round: the one there, or a new one under the minted id.
function stepFor(
  placing: Placing,
  level: PlacedLevel,
  parentRoundId: string | null,
): CrViewRunStep {
  const found = placing.steps.find(
    (one) => one.parentRoundId === parentRoundId && one.stepKey === level.stepKey,
  );
  if (found !== undefined) return found;
  if (placing.taken.has(level.stepId)) placing.refuse(`id ${level.stepId} is taken`);
  const step: CrViewRunStep = {
    id: level.stepId,
    parentRoundId,
    stepKey: level.stepKey,
    phaseNumber: level.phaseNumber,
    stepIndex: level.stepIndex,
    kind: level.kind,
    rounds: [],
  };
  placing.taken.add(step.id);
  placing.steps.push(step);
  return step;
}

// The level's round of its step: the one there (as its first placement made it), or a new one.
function roundFor(placing: Placing, step: CrViewRunStep, level: PlacedLevel): CrViewRound {
  const found = step.rounds.find((one) => one.number === level.round);
  if (found !== undefined) return found;
  if (placing.taken.has(level.roundId)) placing.refuse(`id ${level.roundId} is taken`);
  if (level.phaseId !== null && !placing.phases.has(level.phaseId)) {
    placing.refuse(`no phase ${level.phaseId}`);
  }
  // A round a redo opened names a redo of the document (`step_rounds.redo_request_id →
  // redo_requests` before both folded in).
  if (
    level.openedBy === 'redo' &&
    level.redoRequestId !== null &&
    !placing.redos.has(level.redoRequestId)
  ) {
    placing.refuse(`no redo ${level.redoRequestId}`);
  }
  const round: CrViewRound = {
    id: level.roundId,
    number: level.round,
    openedBy: level.openedBy,
    redoRequestId: level.openedBy === 'redo' ? level.redoRequestId : null,
    gateCycle: level.gateCycle,
    phaseId: level.phaseId,
    openedAt: placing.change.at,
    source: placing.change.source,
  };
  placing.taken.add(round.id);
  step.rounds.push(round);
  return round;
}

export function runPlaced(doc: CrDocument, change: Change<'runPlaced'>): CrDocument {
  const refuse = (why: string): never => {
    throw new CrChangeRefusedError(change.kind, why);
  };
  const problem = pathProblem(change.levels.map(({ redoRequestId: _redo, ...level }) => level));
  if (problem !== null) refuse(problem);
  const runs = doc.view.runs ?? [];
  const run = runs.find((one) => one.id === change.runId);
  if (run === undefined) return refuse(`no run ${change.runId}`);
  const placing: Placing = {
    phases: new Set((doc.view.phases ?? []).map((phase) => phase.id)),
    redos: new Set((doc.view.redos ?? []).map((redo) => redo.id)),
    taken: runIdsOf(runs),
    steps: run.steps.map((step) => ({ ...step, rounds: [...step.rounds] })),
    change,
    refuse,
  };
  let parentRoundId: string | null = null;
  for (const level of change.levels) {
    const step = stepFor(placing, level, parentRoundId);
    parentRoundId = roundFor(placing, step, level).id;
  }
  const { steps } = placing;
  return next(doc, {
    ...doc.view,
    runs: runs.map((one) => (one.id === run.id ? { ...one, steps } : one)),
  });
}

// A seed's tree: into a change request with no run, its numbers 1… unique, every id unique, every
// nested step in a round of its own run, the current run one of them and open.
export function runsRestored(doc: CrDocument, change: Change<'runsRestored'>): CrDocument {
  const refuse = (why: string): never => {
    throw new CrChangeRefusedError(change.kind, why);
  };
  if ((doc.view.runs ?? []).length > 0) refuse('the change request has runs');
  const numbers = new Set(change.runs.map((run) => run.number));
  if (numbers.size !== change.runs.length) refuse('two runs share a number');
  const ids = [
    ...change.runs.map((run) => run.id),
    ...change.runs.flatMap((run) => run.steps.map((step) => step.id)),
    ...change.runs.flatMap((run) =>
      run.steps.flatMap((step) => step.rounds.map((round) => round.id)),
    ),
  ];
  if (new Set(ids).size !== ids.length) refuse('two rows share an id');
  for (const run of change.runs) {
    const rounds = new Set(run.steps.flatMap((step) => step.rounds.map((round) => round.id)));
    const nested = run.steps.find(
      (step) => step.parentRoundId !== null && !rounds.has(step.parentRoundId),
    );
    if (nested !== undefined) refuse(`step ${nested.id} is nested in no round of its run`);
  }
  if (change.currentRunId !== null) {
    const current = change.runs.find((run) => run.id === change.currentRunId);
    if (current?.endedAt !== null) refuse(`run ${change.currentRunId} is not an open run of it`);
  }
  return next(doc, { ...doc.view, runs: change.runs, currentRunId: change.currentRunId });
}

// ---- Implementation phases ----------------------------------------------------------------------

export function phaseCreated(doc: CrDocument, change: Change<'phaseCreated'>): CrDocument {
  const phases = doc.view.phases ?? [];
  const { phase } = change;
  const refuse = (why: string): never => {
    throw new CrChangeRefusedError(change.kind, why);
  };
  if (phases.some((one) => one.id === phase.id)) refuse(`phase ${phase.id} exists`);
  const generation =
    phases
      .filter((one) => one.phaseNumber === phase.phaseNumber)
      .reduce((max, one) => Math.max(max, one.generation), 0) + 1;
  if (phase.generation !== generation) {
    refuse(
      `phase ${String(phase.phaseNumber)} generation ${String(phase.generation)} is not the next (${String(generation)})`,
    );
  }
  if (phase.runId !== null && !(doc.view.runs ?? []).some((run) => run.id === phase.runId)) {
    refuse(`no run ${phase.runId}`);
  }
  return next(doc, { ...doc.view, phases: [...phases, phase] });
}

// The phases with `ids` changed by `edit`, after each passed `guard`; refused when one is missing.
function withPhases(
  doc: CrDocument,
  change: CrChange,
  ids: readonly string[],
  guard: (phase: CrViewPhase) => string | null,
  edit: (phase: CrViewPhase) => CrViewPhase,
): CrDocument {
  const phases = doc.view.phases ?? [];
  const wanted = new Set(ids);
  for (const id of wanted) {
    const phase = phases.find((one) => one.id === id);
    if (phase === undefined) throw new CrChangeRefusedError(change.kind, `no phase ${id}`);
    const why = guard(phase);
    if (why !== null) throw new CrChangeRefusedError(change.kind, `phase ${id} ${why}`);
  }
  return next(doc, {
    ...doc.view,
    phases: phases.map((phase) => (wanted.has(phase.id) ? edit(phase) : phase)),
  });
}

const anyPhase = (): null => null;

export function phaseStatusSet(doc: CrDocument, change: Change<'phaseStatusSet'>): CrDocument {
  return withPhases(doc, change, [change.phaseId], anyPhase, (phase) => ({
    ...phase,
    status: change.status,
    startedAt:
      change.status === 'in_progress' && phase.startedAt === null ? change.at : phase.startedAt,
    completedAt:
      change.status === 'completed' && phase.completedAt === null ? change.at : phase.completedAt,
    updatedAt: change.at,
  }));
}

export function phaseCommitRecorded(
  doc: CrDocument,
  change: Change<'phaseCommitRecorded'>,
): CrDocument {
  return withPhases(doc, change, [change.phaseId], anyPhase, (phase) => ({
    ...phase,
    commitSha: change.sha,
    commitMessage: change.message,
    updatedAt: change.at,
  }));
}

function superseded(phase: CrViewPhase, at: string): CrViewPhase {
  return phase.supersededAt === null ? { ...phase, supersededAt: at, updatedAt: at } : phase;
}

export function phasesSuperseded(doc: CrDocument, change: Change<'phasesSuperseded'>): CrDocument {
  return withPhases(doc, change, change.phaseIds, anyPhase, (phase) =>
    superseded(phase, change.at),
  );
}

// Archiving wins over a reset; a reset phase must be live.
export function phasesRedone(doc: CrDocument, change: Change<'phasesRedone'>): CrDocument {
  const archived = new Set(change.superseded);
  const reset = change.reset.filter((id) => !archived.has(id));
  const resetIds = new Set(reset);
  return withPhases(
    doc,
    change,
    [...archived, ...reset],
    (phase) => (resetIds.has(phase.id) && phase.supersededAt !== null ? 'is superseded' : null),
    (phase) =>
      archived.has(phase.id)
        ? superseded(phase, change.at)
        : {
            ...phase,
            status: 'pending',
            startedAt: null,
            completedAt: null,
            commitSha: null,
            commitMessage: null,
            updatedAt: change.at,
          },
  );
}

export function phaseChangesRecorded(
  doc: CrDocument,
  change: Change<'phaseChangesRecorded'>,
): CrDocument {
  return withPhases(doc, change, [change.phaseId], anyPhase, (phase) => ({
    ...phase,
    changes: change.changes,
  }));
}
