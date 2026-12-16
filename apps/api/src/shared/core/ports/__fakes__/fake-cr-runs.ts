// The run history in the in-memory CR store documents (one-cr-store 6.1), for the fakes that read
// it beside their own rows and for the fixtures that seed it. The fakes read a change request's
// current run as the Postgres adapters do — from its document (`currentRunId`, `runs`). A
// fixture's write puts runs, rounds and placements in as they stand, past the rules (as
// `TestPersonAsks.seed` puts an ask); every production write goes through `IRecordPlacement`
// (`CrStoreRecordPlacement`).

import type { CrView, CrViewRun } from '@rogo/api-schemas';

import { attemptLinkOf } from '../../../../change-requests/core/domain/cr-store/attempt.js';
import { parseCrView } from '../../../../change-requests/core/domain/cr-store/view.js';
import type {
  CrRun,
  RunStep,
  Seat,
  StepRound,
} from '../../../../change-requests/core/domain/run-history.js';
import {
  crRunOf,
  runStepOf,
  stepRoundOf,
  viewRunsOf,
} from '../../../../change-requests/core/run-history/cr-store-runs.js';
import type { ChangeRequest } from '../../domain/types.js';

import { createFakeCrDocument } from './FakeCrStore.js';
import type { InMemoryStore } from './store.js';

// The change request's current run and whether it had any, from its document.
export function fakeRunScope(
  store: InMemoryStore,
  crId: string,
): { currentRunId: string | null; hasRuns: boolean } {
  const view = store.crDocuments.get(crId)?.view;
  const currentRunId = view?.currentRunId ?? null;
  return { currentRunId, hasRuns: currentRunId !== null || (view?.runs ?? []).length > 0 };
}

// The change request's runs as the run history reads them, by number.
export function fakeRunsOf(store: InMemoryStore, crId: string): CrRun[] {
  return (store.crDocuments.get(crId)?.view.runs ?? [])
    .map((run) => crRunOf(crId, run))
    .toSorted((a, b) => a.number - b.number);
}

// The change request's run history flattened as the ports' entities: its runs, every step and
// round, and its current run.
export function fakeRunTree(
  store: InMemoryStore,
  crId: string,
): { runs: CrRun[]; steps: RunStep[]; rounds: StepRound[]; currentRunId: string | null } {
  const view = store.crDocuments.get(crId)?.view;
  const runs = view?.runs ?? [];
  return {
    runs: fakeRunsOf(store, crId),
    steps: runs.flatMap((run) => run.steps.map((step) => runStepOf(run, step))),
    rounds: runs.flatMap((run) =>
      run.steps.flatMap((step) => step.rounds.map((round) => stepRoundOf(run, step, round))),
    ),
    currentRunId: view?.currentRunId ?? null,
  };
}

// The change request's CR row (and, for a bare id, a change request stub), made for a fixture.
export function ensureFakeCrDocument(store: InMemoryStore, crId: string): void {
  if (!store.changeRequests.has(crId)) {
    store.changeRequests.set(crId, { id: crId, repositoryId: 'repo' } as ChangeRequest);
  }
  if (!store.crDocuments.has(crId)) {
    createFakeCrDocument(store, crId, { generation: 0, status: 'draft' });
  }
}

// A fixture's edit of a change request's document, checked against its schema.
export function editFakeCrView(
  store: InMemoryStore,
  crId: string,
  edit: (view: CrView) => CrView,
): void {
  ensureFakeCrDocument(store, crId);
  const row = store.crDocuments.get(crId);
  if (row === undefined) throw new Error(`no CR row ${crId}`);
  const view = parseCrView(edit(structuredClone(row.view)));
  // The progress object the document held stays the same one (`DocProgressMap` hands it out, so a
  // fixture editing a state it read edits the stored one) — an edit of the run history leaves it.
  const progress = row.view.progress;
  store.crDocuments.set(crId, {
    ...row,
    view: progress === undefined ? view : { ...view, progress },
  });
}

// A run put in its change request's document; `current` makes it the current run.
export function seedFakeRun(
  store: InMemoryStore,
  run: CrRun,
  options: { readonly current?: boolean } = {},
): void {
  const [viewRun] = viewRunsOf({ runs: [run], steps: [], rounds: [] });
  if (viewRun === undefined) return;
  editFakeCrView(store, run.changeRequestId, (view) => ({
    ...view,
    runs: [...(view.runs ?? []).filter((one) => one.id !== run.id), viewRun],
    ...(options.current === true && { currentRunId: run.id }),
  }));
}

export function setFakeCurrentRun(store: InMemoryStore, crId: string, runId: string | null): void {
  editFakeCrView(store, crId, (view) => ({ ...view, currentRunId: runId }));
}

// The run holding `runId`, in its change request's document.
function crOfRun(store: InMemoryStore, runId: string): string {
  for (const row of store.crDocuments.values()) {
    if ((row.view.runs ?? []).some((run) => run.id === runId)) return row.crId;
  }
  throw new Error(`no run ${runId} in any document`);
}

// A step (made once per run, parent round and key) and one of its rounds, put in the run's
// document.
export function seedFakeRound(
  store: InMemoryStore,
  input: { readonly step: RunStep; readonly round: Omit<StepRound, 'runStepId'> },
): void {
  const crId = crOfRun(store, input.step.runId);
  editFakeCrView(store, crId, (view) => ({
    ...view,
    runs: (view.runs ?? []).map((run): CrViewRun => {
      if (run.id !== input.step.runId) return run;
      const existing = run.steps.find(
        (step) =>
          step.parentRoundId === input.step.parentRoundId && step.stepKey === input.step.stepKey,
      );
      const [tree] = viewRunsOf({
        runs: [crRunStub(run)],
        steps: [{ ...input.step, id: existing?.id ?? input.step.id }],
        rounds: [{ ...input.round, runStepId: existing?.id ?? input.step.id }],
      });
      const step = tree?.steps[0];
      const round = step?.rounds[0];
      if (step === undefined || round === undefined) return run;
      if (existing === undefined) return { ...run, steps: [...run.steps, step] };
      return { ...run, steps: run.steps.map((one) => withRound(one, existing.id, round)) };
    }),
  }));
}

// The step with `round` in place of its round of that id, when it is the step `stepId`.
function withRound(
  step: CrViewRun['steps'][number],
  stepId: string,
  round: CrViewRun['steps'][number]['rounds'][number],
): CrViewRun['steps'][number] {
  if (step.id !== stepId) return step;
  return { ...step, rounds: [...step.rounds.filter((one) => one.id !== round.id), round] };
}

function crRunStub(run: CrViewRun): CrRun {
  return {
    id: run.id,
    changeRequestId: '',
    number: run.number,
    reason: run.reason,
    redoRequestId: run.redoRequestId,
    startedAt: new Date(run.startedAt),
    startedBy: run.startedBy,
    endedAt: run.endedAt === null ? null : new Date(run.endedAt),
    endReason: run.endReason,
    source: run.source,
  };
}

// A record's placement as the store's attempts keep it, its link read from its document.
export function placeFakeRecord(
  store: InMemoryStore,
  recordId: string,
  placement: { readonly runId: string; readonly roundId: string; readonly seat: Seat },
): void {
  const crId = crOfRun(store, placement.runId);
  const runs = store.crDocuments.get(crId)?.view.runs ?? [];
  const link = attemptLinkOf(
    {
      runs,
      steps: runs.flatMap((run) => run.steps),
      rounds: runs.flatMap((run) =>
        run.steps.flatMap((step) =>
          step.rounds.map((round) => ({ ...round, runStepId: step.id, runId: run.id })),
        ),
      ),
    },
    placement.roundId,
  );
  store.attemptPlacements.set(recordId, {
    runId: placement.runId,
    roundId: placement.roundId,
    seatKind: placement.seat.kind,
    seatKey: placement.seat.key,
    stepKey: link?.stepKey ?? '',
    run: link?.run ?? 0,
    round: link?.round ?? 0,
  });
  const record = store.activityRecords.get(recordId);
  if (record !== undefined && record.runId !== placement.runId) {
    store.activityRecords.set(recordId, { ...record, runId: placement.runId });
  }
}
