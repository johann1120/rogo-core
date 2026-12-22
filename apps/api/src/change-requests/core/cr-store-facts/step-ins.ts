// A person's step-ins through the CR store (one-cr-store 6.3): `IStepIns`, the port the api and the
// worker's executor use, kept as it was, over `doc.stepIns`. Every state change is the rule's
// guarded move (`stepInMoved` only from the outcomes it may come from), so two writers racing never
// both win; one open steer per change request is the rule too.
//
// The step-in's attempt: `step_ins.activity_record_id → activity_records` is held here, read before
// apply — a step-in on (or moved to) an attempt the change request does not have is refused, as
// the foreign key refused it.
//
// The current-run readers (an open steer, a slot's pending steers, an unclaimed carry-on, a
// person's open step-ins) keep only the step-ins whose attempt is in the change request's current
// run (activity-data-model 5.1), as the table's readers joined on the attempt.

import { randomUUID } from 'node:crypto';
import type { CrViewStepIn } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { CrChange } from '../domain/cr-store/changes.js';
import { currentRunScopeFromHistory } from '../domain/run-history-scope.js';
import { getChangeRequestGateway } from '../ports/ChangeRequestGateway.port.js';
import type { ICrCheckpointWrites } from '../ports/CrCheckpointWrites.port.js';
import type { ICrStore } from '../ports/CrStore.port.js';
import type { IRunHistory } from '../ports/RunHistory.port.js';
import {
  type IStepIns,
  isCycleOf,
  type NewStepIn,
  type StepInAnchor,
  type StepInOutcome,
  type StepInPatch,
  type StepInRetirement,
  type StepInRow,
  StepInTakenError,
} from '../ports/StepIns.port.js';
import { dateOf, isoOf, readOwner, writeThroughStore } from './write.js';

const NOT_OVER: ReadonlySet<StepInOutcome> = new Set(['pending', 'stopped', 'carried_on', 'open']);

// Which of a change request's attempts are in its current run.
export type CurrentRunAttempts = (crId: string) => Promise<(activityRecordId: string) => boolean>;

// A step-in of a document as the port's row, in the column order the table had.
export function stepInRowOf(crId: string, stepIn: CrViewStepIn): StepInRow {
  return {
    id: stepIn.id,
    changeRequestId: crId,
    activityRecordId: stepIn.activityRecordId,
    stepKey: stepIn.stepKey,
    phaseId: stepIn.phaseId,
    mode: stepIn.mode,
    requestedBy: stepIn.requestedBy,
    conversationId: stepIn.conversationId,
    outcome: stepIn.outcome,
    anchor: stepIn.anchor as unknown as StepInAnchor | null,
    requestedAt: new Date(stepIn.requestedAt),
    stoppedAt: dateOf(stepIn.stoppedAt),
    endedAt: dateOf(stepIn.endedAt),
    stopWaitMs: stepIn.stopWaitMs,
    carryOnMessage: stepIn.carryOnMessage,
    carriedOnBy: stepIn.carriedOnBy,
    carriedOnAt: dateOf(stepIn.carriedOnAt),
    carryOnRecordId: stepIn.carryOnRecordId,
    carryOnResumed: stepIn.carryOnResumed,
  };
}

// The step-ins of a document, oldest first.
export function stepInsOf(crId: string, stepIns: readonly CrViewStepIn[] | undefined): StepInRow[] {
  return (stepIns ?? [])
    .toSorted((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt))
    .map((stepIn) => stepInRowOf(crId, stepIn));
}

function patchOf(patch: StepInPatch): Extract<CrChange, { kind: 'stepInMoved' }>['patch'] {
  return {
    ...(patch.activityRecordId !== undefined && { activityRecordId: patch.activityRecordId }),
    ...(patch.anchor !== undefined && {
      anchor: patch.anchor as unknown as Record<string, unknown> | null,
    }),
    ...(patch.stoppedAt !== undefined && { stoppedAt: isoOf(patch.stoppedAt) }),
    ...(patch.endedAt !== undefined && { endedAt: isoOf(patch.endedAt) }),
    ...(patch.stopWaitMs !== undefined && { stopWaitMs: patch.stopWaitMs }),
    ...(patch.carryOnMessage !== undefined && { carryOnMessage: patch.carryOnMessage }),
    ...(patch.carriedOnBy !== undefined && { carriedOnBy: patch.carriedOnBy }),
    ...(patch.carriedOnAt !== undefined && { carriedOnAt: isoOf(patch.carriedOnAt) }),
    ...(patch.carryOnRecordId !== undefined && { carryOnRecordId: patch.carryOnRecordId }),
    ...(patch.carryOnResumed !== undefined && { carryOnResumed: patch.carryOnResumed }),
    ...(patch.conversationId !== undefined && { conversationId: patch.conversationId }),
  };
}

const isOpenSteer = (stepIn: CrViewStepIn): boolean =>
  stepIn.mode === 'steer' && (stepIn.outcome === 'pending' || stepIn.outcome === 'stopped');

export interface CrStoreStepInsDeps {
  readonly store: () => ICrStore;
  readonly checkpoints: ICrCheckpointWrites;
  // The current run's attempts; by default the run history's current run over the store's attempts.
  readonly currentRun?: CurrentRunAttempts;
  readonly history?: () => Pick<IRunHistory, 'currentRun' | 'runs'> | undefined;
  readonly now?: () => Date;
}

export class CrStoreStepIns implements IStepIns {
  private readonly store: () => ICrStore;
  private readonly now: () => Date;
  private readonly currentRun: CurrentRunAttempts;

  constructor(private readonly deps: CrStoreStepInsDeps) {
    this.store = deps.store;
    this.now = deps.now ?? (() => new Date());
    this.currentRun =
      deps.currentRun ??
      (async (crId) => {
        const [attempts, scope] = await Promise.all([
          this.store().attempts.list(crId),
          currentRunScopeFromHistory(crId, deps.history?.()),
        ]);
        const runOf = new Map(attempts.map((attempt) => [attempt.id, attempt.runId ?? null]));
        return (activityRecordId) => scope.includes({ runId: runOf.get(activityRecordId) ?? null });
      });
  }

  // The attempt a step-in names is one of its change request's.
  private async requireAttempt(crId: string, activityRecordId: string): Promise<void> {
    const attempts = await this.store().attempts.list(crId);
    if (!attempts.some((attempt) => attempt.id === activityRecordId)) {
      throw new Error(`change request ${crId} has no attempt ${activityRecordId}`);
    }
  }

  private async owner(id: string): Promise<{ crId: string; stepIn: CrViewStepIn } | null> {
    const store = this.store();
    const owned = await readOwner(
      store,
      await store.index.holding('stepIns', { id }, { limit: 1 }),
    );
    const stepIn = owned?.read.view.stepIns?.find((one) => one.id === id);
    return owned === null || stepIn === undefined ? null : { crId: owned.crId, stepIn };
  }

  // The change request's step-ins its current run keeps, with `keep` holding.
  private async ofCurrentRun(
    crId: string,
    keep: (stepIn: CrViewStepIn) => boolean,
  ): Promise<CrViewStepIn[]> {
    const read = await this.store().read(crId);
    const candidates = (read?.view.stepIns ?? []).filter((stepIn) => keep(stepIn));
    if (candidates.length === 0) return [];
    const inRun = await this.currentRun(crId);
    return candidates.filter((stepIn) => inRun(stepIn.activityRecordId));
  }

  async create(row: NewStepIn): Promise<StepInRow> {
    await this.requireAttempt(row.changeRequestId, row.activityRecordId);
    const stepIn: Extract<CrChange, { kind: 'stepInRequested' }>['stepIn'] = {
      id: row.id ?? randomUUID(),
      activityRecordId: row.activityRecordId,
      stepKey: row.stepKey,
      phaseId: row.phaseId,
      mode: row.mode,
      requestedBy: row.requestedBy,
      conversationId: row.conversationId,
      outcome: row.outcome,
      anchor: null,
      requestedAt: this.now().toISOString(),
      stoppedAt: null,
      endedAt: null,
      stopWaitMs: null,
      carryOnMessage: null,
      carriedOnBy: null,
      carriedOnAt: null,
      carryOnRecordId: null,
      carryOnResumed: null,
    };
    const written = await writeThroughStore(this.store(), row.changeRequestId, (read) => {
      const stepIns = read.view.stepIns ?? [];
      if (isOpenSteer(stepIn) && stepIns.some((one) => isOpenSteer(one))) {
        throw new StepInTakenError(row.changeRequestId);
      }
      return {
        change: { kind: 'stepInRequested', stepIn },
        opId: `step-in:${stepIn.id}:requested`,
      };
    });
    if (written.read === null) throw new Error(`ChangeRequest ${row.changeRequestId} not found`);
    return stepInRowOf(row.changeRequestId, stepIn);
  }

  async get(id: string): Promise<StepInRow | null> {
    const owned = await this.owner(id);
    return owned === null ? null : stepInRowOf(owned.crId, owned.stepIn);
  }

  async remove(id: string): Promise<void> {
    const owned = await this.owner(id);
    if (owned === null) return;
    await writeThroughStore(this.store(), owned.crId, (read) =>
      read.view.stepIns?.some((one) => one.id === id) === true
        ? { change: { kind: 'stepInRemoved', stepInId: id }, opId: `step-in:${id}:removed` }
        : null,
    );
  }

  async openSteerOf(changeRequestId: string): Promise<StepInRow | null> {
    const [open] = await this.ofCurrentRun(changeRequestId, isOpenSteer);
    return open === undefined ? null : stepInRowOf(changeRequestId, open);
  }

  async listForChangeRequest(changeRequestId: string): Promise<StepInRow[]> {
    const read = await this.store().read(changeRequestId);
    return stepInsOf(changeRequestId, read?.view.stepIns);
  }

  async listOpenBy(requestedBy: string, viewer: Viewer): Promise<StepInRow[]> {
    // Over every change request this person stepped into: theirs, then each one's current run.
    const owned = await this.store().index.holding('stepIns', { requestedBy });
    const read = viewer.restrictedTo()
      ? await getChangeRequestGateway().summaries(owned, viewer)
      : undefined;
    const crIds = read?.map((row) => row.id) ?? owned;
    const rows = await Promise.all(
      crIds.map(async (crId) => {
        const open = await this.ofCurrentRun(
          crId,
          (stepIn) => stepIn.requestedBy === requestedBy && NOT_OVER.has(stepIn.outcome),
        );
        return open.map((stepIn) => stepInRowOf(crId, stepIn));
      }),
    );
    return rows.flat().toSorted((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime());
  }

  async transition(
    id: string,
    from: readonly StepInOutcome[],
    to: StepInOutcome,
    patch: StepInPatch = {},
  ): Promise<StepInRow | null> {
    const owned = await this.owner(id);
    if (owned === null) return null;
    if (patch.activityRecordId !== undefined) {
      await this.requireAttempt(owned.crId, patch.activityRecordId);
    }
    const written = await writeThroughStore(this.store(), owned.crId, (read) => {
      const stepIn = read.view.stepIns?.find((one) => one.id === id);
      if (stepIn === undefined || !from.includes(stepIn.outcome)) return null;
      return {
        change: { kind: 'stepInMoved', stepInId: id, from: [...from], to, patch: patchOf(patch) },
        opId: `step-in:${id}:${to}`,
      };
    });
    if (!written.applied) return null;
    const moved = written.read?.view.stepIns?.find((one) => one.id === id);
    return moved === undefined ? null : stepInRowOf(owned.crId, moved);
  }

  // Under the change request's lock: only while the state projection is still at the owner
  // decision's generation and seq, and the step-in is still the one it decided on.
  async supersedeIfCurrent(input: StepInRetirement): Promise<StepInRow | null> {
    const applied = await this.deps.checkpoints.apply(
      input.changeRequestId,
      `step-in:${input.id}:retired:${randomUUID()}`,
      (read, at) => {
        if (at.projection?.generation !== input.generation || at.projection.seq !== input.seq) {
          return null;
        }
        const stepIn = read.view.stepIns?.find((one) => one.id === input.id);
        if (
          stepIn?.activityRecordId !== input.activityRecordId ||
          stepIn.outcome !== input.outcome ||
          (input.outcome === 'carried_on' && stepIn.carryOnRecordId !== null)
        ) {
          return null;
        }
        return {
          kind: 'stepInMoved',
          stepInId: input.id,
          from: [input.outcome],
          to: 'superseded',
          patch: { endedAt: input.endedAt.toISOString() },
        };
      },
    );
    const retired = applied?.view.stepIns?.find((one) => one.id === input.id);
    return retired === undefined ? null : stepInRowOf(input.changeRequestId, retired);
  }

  async pendingOfSlot(changeRequestId: string, stepKey: string): Promise<StepInRow[]> {
    const rows = await this.ofCurrentRun(
      changeRequestId,
      (stepIn) =>
        stepIn.stepKey === stepKey && stepIn.mode === 'steer' && stepIn.outcome === 'pending',
    );
    return rows.map((stepIn) => stepInRowOf(changeRequestId, stepIn));
  }

  // The oldest carried-on steer of `stepId`'s cycles in the current run, taken once.
  async claimCarriedOn(
    changeRequestId: string,
    stepId: string,
    recordId: string,
  ): Promise<StepInRow | null> {
    const inRun = await this.currentRun(changeRequestId);
    const seen: { claimed: string | null } = { claimed: null };
    const written = await writeThroughStore(this.store(), changeRequestId, (read) => {
      const candidate = (read.view.stepIns ?? [])
        .filter(
          (stepIn) =>
            stepIn.outcome === 'carried_on' &&
            stepIn.carryOnRecordId === null &&
            isCycleOf(stepIn.stepKey, stepId) &&
            inRun(stepIn.activityRecordId),
        )
        .toSorted(
          (a, b) =>
            (a.carriedOnAt === null ? Infinity : Date.parse(a.carriedOnAt)) -
            (b.carriedOnAt === null ? Infinity : Date.parse(b.carriedOnAt)),
        )[0];
      seen.claimed = candidate?.id ?? null;
      if (candidate === undefined) return null;
      return {
        change: { kind: 'stepInClaimed', stepInId: candidate.id, recordId },
        opId: `step-in:${candidate.id}:claimed`,
      };
    });
    const id = seen.claimed;
    if (!written.applied || id === null) return null;
    const row = written.read?.view.stepIns?.find((one) => one.id === id);
    return row === undefined ? null : stepInRowOf(changeRequestId, row);
  }

  async unclaimedCarriedOn(changeRequestId: string): Promise<StepInRow[]> {
    const rows = await this.ofCurrentRun(
      changeRequestId,
      (stepIn) => stepIn.outcome === 'carried_on' && stepIn.carryOnRecordId === null,
    );
    return rows.map((stepIn) => stepInRowOf(changeRequestId, stepIn));
  }
}
