// A person's redos through the CR store (one-cr-store 6.3): `IRedoRequests`, the port the api,
// the workflow's `prepareRedo` and the executor use, kept as it was, over `doc.redos`. A request is
// found by its id or its execution id through the store's index (`holding('redos', …)`), since
// those callers hold no change request id. Its id is the one the run history's rounds and a merge
// conflict name, kept as the backfill copied it.

import { randomUUID } from 'node:crypto';

import type { CrViewRedo } from '@rogo/api-schemas';

import type { CrChange } from '../domain/cr-store/changes.js';
import type { ICrStore } from '../ports/CrStore.port.js';
import type {
  IRedoRequests,
  NewRedoRequest,
  RedoRequest,
  RedoStamp,
} from '../ports/RedoRequests.port.js';
import { dateOf, readOwner, writeThroughStore } from './write.js';

type FiledRedo = Extract<CrChange, { kind: 'redoFiled' }>['redo'];

// A redo of a document as the port's row, in the column order the table had.
export function redoRequestOf(crId: string, redo: CrViewRedo): RedoRequest {
  return {
    id: redo.id,
    changeRequestId: crId,
    number: redo.number,
    stepIndex: redo.stepIndex,
    phaseId: redo.phaseId,
    stepKey: redo.stepKey,
    label: redo.label,
    instructions: redo.instructions,
    updateBase: redo.updateBase,
    replaces: redo.replaces,
    requestedBy: redo.requestedBy,
    requestedAt: new Date(redo.requestedAt),
    headBefore: redo.headBefore,
    resetTo: redo.resetTo,
    baseAfter: redo.baseAfter,
    conflict: redo.conflict,
    phasesSupersededAt: dateOf(redo.phasesSupersededAt),
    appliedAt: dateOf(redo.appliedAt),
    outcome: redo.outcome,
    reason: redo.reason,
    executionId: redo.executionId,
  };
}

// The redos of a document, by number.
export function redosOf(crId: string, redos: readonly CrViewRedo[] | undefined): RedoRequest[] {
  return (redos ?? [])
    .toSorted((a, b) => a.number - b.number)
    .map((redo) => redoRequestOf(crId, redo));
}

export class CrStoreRedoRequests implements IRedoRequests {
  constructor(
    private readonly store: () => ICrStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async owner(
    probe: { readonly id: string } | { readonly executionId: string },
  ): Promise<{ crId: string; redo: CrViewRedo } | null> {
    const store = this.store();
    const owned = await readOwner(store, await store.index.holding('redos', probe, { limit: 1 }));
    const redo = owned?.read.view.redos?.find((one) =>
      'id' in probe ? one.id === probe.id : one.executionId === probe.executionId,
    );
    return owned === null || redo === undefined ? null : { crId: owned.crId, redo };
  }

  create(input: NewRedoRequest): Promise<RedoRequest> {
    return this.file(input, null).then((filed) => filed.request);
  }

  async createOnce(
    input: NewRedoRequest,
    executionId: string,
  ): Promise<{ request: RedoRequest; created: boolean }> {
    const existing = await this.findByExecutionId(executionId);
    if (existing !== null) return { request: existing, created: false };
    return await this.file(input, executionId);
  }

  // The next request, its number the highest so far plus one — or, under an execution id another
  // call filed meanwhile, that call's request.
  private async file(
    input: NewRedoRequest,
    executionId: string | null,
  ): Promise<{ request: RedoRequest; created: boolean }> {
    const id = randomUUID();
    const requestedAt = this.now().toISOString();
    let filed: CrViewRedo | undefined;
    const written = await writeThroughStore(this.store(), input.changeRequestId, (read) => {
      const redos = read.view.redos ?? [];
      filed =
        executionId === null ? undefined : redos.find((one) => one.executionId === executionId);
      if (filed !== undefined) return null;
      const redo: FiledRedo = {
        id,
        number: Math.max(0, ...redos.map((one) => one.number)) + 1,
        stepIndex: input.stepIndex,
        phaseId: input.phaseId,
        stepKey: input.stepKey,
        label: input.label,
        instructions: input.instructions,
        updateBase: input.updateBase,
        replaces: input.replaces,
        requestedBy: input.requestedBy,
        requestedAt,
        headBefore: null,
        resetTo: null,
        baseAfter: null,
        conflict: null,
        phasesSupersededAt: null,
        appliedAt: null,
        outcome: null,
        reason: null,
        executionId,
      };
      filed = redo;
      return { change: { kind: 'redoFiled', redo }, opId: `redo:${id}:filed` };
    });
    if (written.read === null || filed === undefined) {
      throw new Error(`ChangeRequest ${input.changeRequestId} not found`);
    }
    return { request: redoRequestOf(input.changeRequestId, filed), created: written.applied };
  }

  async findByExecutionId(executionId: string): Promise<RedoRequest | null> {
    const owned = await this.owner({ executionId });
    return owned === null ? null : redoRequestOf(owned.crId, owned.redo);
  }

  async list(changeRequestId: string): Promise<RedoRequest[]> {
    const read = await this.store().read(changeRequestId);
    return redosOf(changeRequestId, read?.view.redos);
  }

  async findById(id: string): Promise<RedoRequest | null> {
    const owned = await this.owner({ id });
    return owned === null ? null : redoRequestOf(owned.crId, owned.redo);
  }

  async keepHeadBefore(id: string, sha: string): Promise<string> {
    const owned = await this.owner({ id });
    if (owned === null) throw new Error(`redo request ${id} not found`);
    const written = await writeThroughStore(this.store(), owned.crId, (read) => {
      const redo = read.view.redos?.find((one) => one.id === id);
      if (redo?.headBefore !== null) return null;
      return { change: { kind: 'redoHeadKept', redoId: id, sha }, opId: `redo:${id}:head` };
    });
    return written.read?.view.redos?.find((one) => one.id === id)?.headBefore ?? sha;
  }

  async stamp(id: string, stamp: RedoStamp): Promise<RedoRequest> {
    const owned = await this.owner({ id });
    if (owned === null) throw new Error(`redo request ${id} not found`);
    const stored = {
      ...(stamp.resetTo !== undefined && { resetTo: stamp.resetTo }),
      ...(stamp.baseAfter !== undefined && { baseAfter: stamp.baseAfter }),
      ...(stamp.conflict !== undefined && { conflict: [...stamp.conflict] }),
      ...(stamp.phasesSupersededAt !== undefined && {
        phasesSupersededAt: stamp.phasesSupersededAt.toISOString(),
      }),
      ...(stamp.appliedAt !== undefined && { appliedAt: stamp.appliedAt.toISOString() }),
      ...(stamp.outcome !== undefined && { outcome: stamp.outcome }),
      ...(stamp.reason !== undefined && { reason: stamp.reason }),
    };
    const written = await writeThroughStore(this.store(), owned.crId, (read) => {
      let clear = stamp.clear;
      if (clear) {
        const redos = read.view.redos ?? [];
        const mine = redos.find((one) => one.id === id);
        if (mine?.appliedAt !== null || mine.outcome === 'update_conflicted') return null;
        if (redos.at(-1)?.id !== id) clear = undefined;
      }
      return {
        change: {
          kind: 'redoStamped',
          redoId: id,
          stamp: stored,
          ...(clear && { clear }),
        },
        opId: `redo:${id}:stamp`,
      };
    });
    const redo = written.read?.view.redos?.find((one) => one.id === id);
    if (redo === undefined) throw new Error(`redo request ${id} not found`);
    return redoRequestOf(owned.crId, redo);
  }
}
