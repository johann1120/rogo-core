// The run history through the CR store (one-cr-store 6.1): `IRecordPlacement` and `IRunHistory`,
// the ports every writer and reader of runs, steps and rounds uses, kept as they were, over
// `doc.runs` and `doc.currentRunId`. A write reads the document, decides on it (`runOpening`, the
// path's steps and rounds not there yet) and applies the one change for it; a write that lost a
// race decides again (`writeDecided`) — so two starts of one change request open one run, and
// parallel panel members that reach one round at once all answer the one round.
//
// A run, a step or a round is found by its id through the store's index (`index.runOwner`), since
// those callers hold no change request id. The records of a round are the attempts the store
// placed in it (`attempts.placed`).

import { randomUUID } from 'node:crypto';

import type { CrView, CrViewRound, CrViewRun, CrViewRunStep } from '@rogo/api-schemas';

import type { RunPlacedLevel } from '../domain/cr-store/changes.js';
import {
  assertPath,
  type CrRun,
  levelOpening,
  type PlacedRecord,
  type Placement,
  type RunStep,
  runOpening,
  type StepRound,
} from '../domain/run-history.js';
import type { ICrStore } from '../ports/CrStore.port.js';
import type {
  EndRunInput,
  IRecordPlacement,
  OpenRunInput,
  PlaceInput,
} from '../ports/RecordPlacement.port.js';
import type { IRunHistory } from '../ports/RunHistory.port.js';

import { writeDecided } from './cr-store-write.js';

const dateOf = (iso: string | null): Date | null => (iso === null ? null : new Date(iso));

// ---- The document's rows as the ports' entities -------------------------------------------------

export function crRunOf(crId: string, run: CrViewRun): CrRun {
  return {
    id: run.id,
    changeRequestId: crId,
    number: run.number,
    reason: run.reason,
    redoRequestId: run.redoRequestId,
    startedAt: new Date(run.startedAt),
    startedBy: run.startedBy,
    endedAt: dateOf(run.endedAt),
    endReason: run.endReason,
    source: run.source,
  };
}

export function runStepOf(run: CrViewRun, step: CrViewRunStep): RunStep {
  return {
    id: step.id,
    runId: run.id,
    parentRoundId: step.parentRoundId,
    stepKey: step.stepKey,
    phaseNumber: step.phaseNumber,
    stepIndex: step.stepIndex,
    kind: step.kind,
  };
}

export function stepRoundOf(run: CrViewRun, step: CrViewRunStep, round: CrViewRound): StepRound {
  return {
    id: round.id,
    runStepId: step.id,
    runId: run.id,
    number: round.number,
    openedBy: round.openedBy,
    redoRequestId: round.redoRequestId,
    gateCycle: round.gateCycle,
    phaseId: round.phaseId,
    openedAt: new Date(round.openedAt),
    source: round.source,
  };
}

// A run history the ports' entities describe (a restored seed's) as the document holds it: each
// step under its run, each round under its step.
export function viewRunsOf(history: {
  readonly runs: readonly CrRun[];
  readonly steps: readonly RunStep[];
  readonly rounds: readonly StepRound[];
}): CrViewRun[] {
  return history.runs.map((run) => ({
    id: run.id,
    number: run.number,
    reason: run.reason,
    redoRequestId: run.redoRequestId,
    startedAt: run.startedAt.toISOString(),
    startedBy: run.startedBy,
    endedAt: run.endedAt?.toISOString() ?? null,
    endReason: run.endReason,
    source: run.source,
    steps: history.steps
      .filter((step) => step.runId === run.id)
      .map((step) => ({
        id: step.id,
        parentRoundId: step.parentRoundId,
        stepKey: step.stepKey,
        phaseNumber: step.phaseNumber,
        stepIndex: step.stepIndex,
        kind: step.kind,
        rounds: history.rounds
          .filter((round) => round.runStepId === step.id)
          .map((round) => ({
            id: round.id,
            number: round.number,
            openedBy: round.openedBy,
            redoRequestId: round.redoRequestId,
            gateCycle: round.gateCycle,
            phaseId: round.phaseId,
            openedAt: round.openedAt.toISOString(),
            source: round.source,
          })),
      })),
  }));
}

function byStep(a: RunStep, b: RunStep): number {
  return a.stepIndex - b.stepIndex || a.stepKey.localeCompare(b.stepKey);
}

// Where a step, a round or a run sits in a document.
interface Located {
  readonly run: CrViewRun;
  readonly step?: CrViewRunStep;
  readonly round?: CrViewRound;
}

function locate(view: CrView | undefined, find: (at: Located) => boolean): Located | null {
  for (const run of view?.runs ?? []) {
    if (find({ run })) return { run };
    for (const step of run.steps) {
      if (find({ run, step })) return { run, step };
      for (const round of step.rounds) if (find({ run, step, round })) return { run, step, round };
    }
  }
  return null;
}

// The path's steps and rounds in a run of the document: the innermost round's id, or null when a
// level is not there yet.
function placedRound(run: CrViewRun, path: PlaceInput['path']): string | null {
  let parentRoundId: string | null = null;
  for (const level of path) {
    const step = run.steps.find(
      (one) => one.parentRoundId === parentRoundId && one.stepKey === level.stepKey,
    );
    const round = step?.rounds.find((one) => one.number === level.round);
    if (round === undefined) return null;
    parentRoundId = round.id;
  }
  return parentRoundId;
}

function runNumbered(view: CrView, input: PlaceInput): CrViewRun {
  const run = (view.runs ?? []).find((one) => one.number === input.runNumber);
  if (run === undefined) {
    throw new Error(
      `run history: change request ${input.changeRequestId} has no run ${String(input.runNumber)}`,
    );
  }
  return run;
}

// ---- Write -------------------------------------------------------------------------------------

export class CrStoreRecordPlacement implements IRecordPlacement {
  constructor(
    private readonly store: () => ICrStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async openRun(input: OpenRunInput): Promise<CrRun> {
    const crId = input.changeRequestId;
    let opened: string | null = null;
    const read = await writeDecided(this.store(), crId, ({ view }) => {
      const runs = (view.runs ?? []).map((run) => crRunOf(crId, run));
      const opening = runOpening(input.cause, runs);
      if (opening.kind === 'existing') {
        opened = opening.run.id;
        return null;
      }
      const at = this.now().toISOString();
      const id = randomUUID();
      opened = id;
      return {
        opId: `runs:open:${input.cause.kind === 'start' ? 'start' : input.cause.redoRequestId}`,
        change: {
          kind: 'runOpened',
          run: {
            id,
            number: opening.number,
            reason: opening.reason,
            redoRequestId: opening.redoRequestId,
            startedAt: at,
            startedBy: input.startedBy,
            endedAt: null,
            endReason: null,
            source: 'workflow',
            steps: [],
          },
          ends: opening.ends === null ? null : { runId: opening.ends.id, at },
        },
      };
    });
    const run = read.view.runs?.find((one) => one.id === opened);
    if (run === undefined) throw new Error(`run history: run ${String(opened)} not opened`);
    return crRunOf(crId, run);
  }

  async endRun(input: EndRunInput): Promise<CrRun | null> {
    const crId = input.changeRequestId;
    let ended: string | null = null;
    const read = await writeDecided(this.store(), crId, ({ view }) => {
      const open =
        (view.runs ?? [])
          .filter((run) => run.endedAt === null)
          .toSorted((a, b) => b.number - a.number)[0] ?? null;
      ended = open?.id ?? null;
      if (open === null && (view.currentRunId ?? null) === null) return null;
      return {
        opId: `runs:end:${open?.id ?? 'none'}`,
        change: {
          kind: 'runEnded',
          runId: open?.id ?? null,
          reason: input.reason,
          at: this.now().toISOString(),
        },
      };
    });
    const run = read.view.runs?.find((one) => one.id === ended);
    return run === undefined ? null : crRunOf(crId, run);
  }

  async place(input: PlaceInput): Promise<Placement> {
    assertPath(input.path);
    const crId = input.changeRequestId;
    const read = await writeDecided(this.store(), crId, ({ view }) => {
      const run = runNumbered(view, input);
      if (placedRound(run, input.path) !== null) return null;
      const levels = input.path.map((level): RunPlacedLevel => {
        const opening = levelOpening(level);
        return {
          stepId: randomUUID(),
          roundId: randomUUID(),
          stepKey: level.stepKey,
          phaseNumber: level.phaseNumber,
          stepIndex: level.stepIndex,
          kind: level.kind,
          round: level.round,
          openedBy: opening.openedBy,
          redoRequestId: opening.redoRequestId,
          gateCycle: level.gateCycle,
          phaseId: level.phaseId,
        };
      });
      return {
        opId: `runs:place:${String(input.runNumber)}`,
        change: {
          kind: 'runPlaced',
          runId: run.id,
          levels,
          source: input.source,
          at: this.now().toISOString(),
        },
      };
    });
    const run = runNumbered(read.view, input);
    const roundId = placedRound(run, input.path);
    if (roundId === null) throw new Error('run history: the path was not placed');
    return { runId: run.id, roundId, seat: { ...input.seat } };
  }
}

// ---- Read --------------------------------------------------------------------------------------

export class CrStoreRunHistory implements IRunHistory {
  constructor(private readonly store: () => ICrStore) {}

  private async view(crId: string): Promise<CrView | undefined> {
    const read = await this.store().read(crId);
    return read?.view;
  }

  // The document holding a run, a step or a round, and where it sits there.
  private async located(
    ref: { readonly runId: string } | { readonly runStepId: string } | { readonly roundId: string },
  ): Promise<Located | null> {
    const crId = await this.store().index.runOwner(ref);
    if (crId === null) return null;
    return locate(await this.view(crId), (at) => {
      if ('runId' in ref) return at.step === undefined && at.run.id === ref.runId;
      if ('runStepId' in ref) return at.round === undefined && at.step?.id === ref.runStepId;
      return at.round?.id === ref.roundId;
    });
  }

  private async withOwner(roundId: string): Promise<string | null> {
    return this.store().index.runOwner({ roundId });
  }

  async currentRun(changeRequestId: string): Promise<CrRun | null> {
    const view = await this.view(changeRequestId);
    const run = view?.runs?.find((one) => one.id === view.currentRunId);
    return run === undefined ? null : crRunOf(changeRequestId, run);
  }

  async runs(changeRequestId: string): Promise<CrRun[]> {
    const view = await this.view(changeRequestId);
    return (view?.runs ?? [])
      .map((run) => crRunOf(changeRequestId, run))
      .toSorted((a, b) => a.number - b.number);
  }

  async stepsOf(runId: string): Promise<RunStep[]> {
    const at = await this.located({ runId });
    if (at === null) return [];
    return at.run.steps
      .filter((step) => step.parentRoundId === null)
      .map((step) => runStepOf(at.run, step))
      .toSorted(byStep);
  }

  async roundsOf(runStepId: string): Promise<StepRound[]> {
    const at = await this.located({ runStepId });
    const step = at?.step;
    if (at === null || step === undefined) return [];
    return step.rounds
      .map((round) => stepRoundOf(at.run, step, round))
      .toSorted((a, b) => a.number - b.number);
  }

  async childStepsOf(roundId: string): Promise<RunStep[]> {
    const at = await this.located({ roundId });
    if (at === null) return [];
    return at.run.steps
      .filter((step) => step.parentRoundId === roundId)
      .map((step) => runStepOf(at.run, step))
      .toSorted(byStep);
  }

  async recordsOfRound(roundId: string): Promise<PlacedRecord[]> {
    const crId = await this.withOwner(roundId);
    if (crId === null) return [];
    const placed = await this.store().attempts.placed(crId);
    return placed.filter((record) => record.roundId === roundId);
  }

  async currentRunRecords(changeRequestId: string): Promise<PlacedRecord[]> {
    const view = await this.view(changeRequestId);
    const current = view?.currentRunId ?? null;
    if (current === null) return [];
    const placed = await this.store().attempts.placed(changeRequestId);
    return placed.filter((record) => record.runId === current);
  }
}
