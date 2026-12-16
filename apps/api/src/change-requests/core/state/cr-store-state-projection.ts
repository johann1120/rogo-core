// The workflow's progress through the CR store (_plans/one-cr-store.md, 8.2, 8.6): the one
// implementation of `ICrStateProjection` and `ICrStateReader`, over `ICrStore` — `doc.progress` is
// what `change_requests.cr_state` held, written only by the progress changes (`progressWritten`,
// `progressAdvanced`, `apply-progress.ts`) under the store's generation fence, version and receipts,
// in the store's transaction with the index columns, the change request's own columns and the
// durable `cr.state.changed` event. Its callers keep their ports.
//
// A stale version (another fact of the document written since it was read) is not a stale
// progress: the write is re-validated against the document the refusal hands back — the progress
// rule decides only on the progress — and applied again.

import { type CrProgressState, progressOfState } from '@rogo/api-schemas';

import { ChangeRequestNotFoundError } from '../../../shared/core/domain/errors.js';
import { CrProjectionConflictError } from '../domain/cr-projection-error.js';
import { CrProgressStaleError } from '../domain/cr-store/apply-progress.js';
import type { CrChange } from '../domain/cr-store/changes.js';
import { CrChangeRefusedError } from '../domain/cr-store/document.js';
import {
  CrGenerationMismatchError,
  CrReceiptConflictError,
  CrStaleVersionError,
  CrStoreMissingError,
} from '../domain/cr-store/errors.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { WorkflowEvent } from '../domain/workflow.js';
import { crStateSnapshotOf, progressProjectionOf } from '../pipeline/read-cr-state-view.js';
import type {
  CrChangesWrite,
  CrProjectionWrite,
  ICrStateProjection,
} from '../ports/CrStateProjection.port.js';
import type {
  CrProgressProjection,
  CrStateProjection,
  ICrStateReader,
} from '../ports/CrStateReader.port.js';
import type { CrApplied, CrFence, CrRead, ICrStore } from '../ports/CrStore.port.js';
import { assertCrState } from './assert.js';
import { assertDraftCancellation } from './draft-cancellation.js';
import { canonicalJson } from './projection.js';

// The change request's own row, as the projection reads it: its title (the audit's digest) and
// who claimed its start (a draft cancelled after its claim is refused).
export interface CrRowFacts {
  readonly title: string;
  readonly startedBy: string | null;
}

// How many times a write is re-validated after a stale version before it gives up.
const REBASES = 8;

function progressOf(read: CrRead): CrProgressProjection | null {
  const progress = read.view.progress;
  return progress === undefined ? null : progressProjectionOf(progress);
}

// The operation id of a whole progress revision: its generation and sequence name it once.
export function progressOpId(state: CrProgressState, mode: string): string {
  return `progress:${mode}:${state.crId}:g${String(state.generation)}:s${String(state.seq)}`;
}

function stateEventOf(applied: CrApplied): WorkflowEvent | undefined {
  return applied.events?.findLast((event) => event.type === 'cr.state.changed');
}

export class CrStoreStateProjection implements ICrStateProjection, ICrStateReader {
  constructor(
    private readonly store: () => ICrStore,
    private readonly rowOf: (crId: string) => Promise<CrRowFacts | null>,
    // The change request's frozen definition: which gate's producer revises (8.4).
    private readonly definitionOf: (crId: string) => Promise<DefinitionSnapshot | null>,
  ) {}

  // The snapshot (8.5): the progress with its record ids read from the attempts' placement.
  async read(crId: string): Promise<CrStateProjection | null> {
    const read = await this.store().read(crId);
    return read === null ? null : this.snapshotOf(crId, read);
  }

  async readMany(crIds: readonly string[]): Promise<CrStateProjection[]> {
    const ids = [...new Set(crIds)];
    const found = await this.store().readMany(ids);
    const snapshots = await Promise.all(
      ids.map((id) => {
        const read = found.get(id);
        return read === undefined ? Promise.resolve(null) : this.snapshotOf(id, read);
      }),
    );
    return snapshots.filter((one): one is CrStateProjection => one !== null);
  }

  private async snapshotOf(crId: string, read: CrRead): Promise<CrStateProjection | null> {
    if (read.view.progress === undefined) return null;
    const [attempts, definition] = await Promise.all([
      this.store().attempts.placed(crId),
      this.definitionOf(crId),
    ]);
    return crStateSnapshotOf(read.view, { attempts, definition });
  }

  project(
    state: CrProgressState,
    correlationId: string,
    reason?: string,
  ): Promise<CrProjectionWrite> {
    return this.write(state, correlationId, reason, 'project');
  }

  cancelDraft(
    state: CrProgressState,
    correlationId: string,
    reason?: string,
  ): Promise<CrProjectionWrite> {
    return this.write(state, correlationId, reason, 'cancelDraft');
  }

  reserveRestart(
    expectedGeneration: number,
    state: CrProgressState,
    correlationId: string,
  ): Promise<CrProjectionWrite> {
    if (state.generation !== expectedGeneration + 1 || state.seq !== 0) {
      throw new CrProjectionConflictError(
        'restart must reserve the next generation at sequence zero',
      );
    }
    return this.write(state, correlationId, 'recovery restart', 'restart', expectedGeneration);
  }

  // The workflow's changes of one decision (8.3, `applyCrChangesFn`): applied at its fence; a stale
  // version re-validated against the progress its ops were taken from and applied again. A
  // generation the document left, a refused rule or a receipt of another change is final.
  async applyChanges(
    crId: string,
    fence: CrFence,
    changes: readonly CrChange[],
  ): Promise<CrChangesWrite> {
    let at = fence;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const applied = await this.store().applyChanges(crId, at, changes);
        const facts = await this.rowOf(crId);
        return {
          outcome: applied.outcome,
          applied,
          title: facts?.title ?? '',
          events: applied.events ?? [],
        };
      } catch (error) {
        if (!(error instanceof CrStaleVersionError) || attempt >= REBASES) throw error;
        assertOpsStillApply(changes, error.current.view.progress?.state ?? null);
        at = { ...at, version: error.current.version };
      }
    }
  }

  private async write(
    written: CrProgressState,
    correlationId: string,
    reason: string | undefined,
    mode: WriteMode,
    expectedGeneration?: number,
  ): Promise<CrProjectionWrite> {
    // A snapshot read back is written as its progress: the record ids are never stored (8.4).
    const state = progressOfState(written);
    assertCrState(state);
    const facts = await this.rowOf(state.crId);
    if (facts === null) throw new ChangeRequestNotFoundError(state.crId);
    for (let attempt = 0; ; attempt += 1) {
      const { projection: prior, fence } = priorOf(state.crId, await this.store().read(state.crId));
      if (mode === 'cancelDraft') {
        // Its claim is read after the document: a start claimed in between moves the document's
        // version (its `stopSet`), so the write below is refused as stale and decided again.
        const row = await this.rowOf(state.crId);
        assertDraftCancellation(prior.state, state, row?.startedBy ?? null);
      }
      const decided = decide(state, prior, expectedGeneration);
      if (decided === 'stale') return { title: facts.title, outcome: 'stale', projection: prior };
      try {
        const applied = await this.store().applyChanges(
          state.crId,
          { ...fence, opId: opIdOf(state, mode) },
          changesOf(state, mode, correlationId, reason),
        );
        return writtenOf(applied, facts.title);
      } catch (error) {
        if (error instanceof CrStaleVersionError && attempt < REBASES) continue;
        return await this.refused(error, state, prior, facts.title, decided === 'same');
      }
    }
  }

  // A refused write as the projection's callers read it: the same content another writer already
  // wrote is idempotent, a progress written past it is stale, any other refusal a conflict.
  private async refused(
    error: unknown,
    state: CrProgressState,
    prior: CrProgressProjection,
    title: string,
    same: boolean,
  ): Promise<CrProjectionWrite> {
    if (
      same &&
      (error instanceof CrChangeRefusedError || error instanceof CrGenerationMismatchError)
    )
      return { title, outcome: 'idempotent', projection: prior };
    if (error instanceof CrProgressStaleError) {
      const read = await this.store().read(state.crId);
      const current = read === null ? null : progressOf(read);
      if (current !== null) return { title, outcome: 'stale', projection: current };
    }
    if (error instanceof CrStoreMissingError) throw new ChangeRequestNotFoundError(state.crId);
    if (
      error instanceof CrGenerationMismatchError ||
      error instanceof CrReceiptConflictError ||
      error instanceof CrChangeRefusedError
    )
      throw new CrProjectionConflictError(error.message);
    throw error;
  }
}

type WriteMode = 'project' | 'cancelDraft' | 'restart';

// The progress a whole revision is written over, with its document's fence; refused when the
// change request has no row, or no progress yet.
function priorOf(
  crId: string,
  read: CrRead | null,
): { readonly projection: CrProgressProjection; readonly fence: Omit<CrFence, 'opId'> } {
  if (read === null) throw new ChangeRequestNotFoundError(crId);
  const projection = progressOf(read);
  if (projection === null)
    throw new CrProjectionConflictError('projection not initialized; generation is not authorized');
  return { projection, fence: { generation: read.generation, version: read.version } };
}

// What a whole revision is against the progress before it, as the projection decided it: the
// same identity again (its content must be the same — idempotent), an older one (stale), or one
// that moves on (`next`) — at the progress's generation, or a restart's reserved next one.
function decide(
  state: CrProgressState,
  prior: CrProgressProjection,
  expectedGeneration: number | undefined,
): 'same' | 'stale' | 'next' {
  if (state.generation === prior.generation && state.seq === prior.seq) {
    if (canonicalJson(state) !== canonicalJson(prior.state))
      throw new CrProjectionConflictError('same projection identity has different content');
    return 'same';
  }
  if (
    state.generation < prior.generation ||
    (state.generation === prior.generation && state.seq < prior.seq)
  )
    return 'stale';
  const authorized =
    expectedGeneration === undefined
      ? state.generation === prior.generation
      : prior.generation === expectedGeneration;
  if (!authorized)
    throw new CrProjectionConflictError('generation not authorized or restart reservation lost');
  return 'next';
}

// A restart's operation id is its recovery's (the generation it starts), any other revision's
// its generation and sequence.
function opIdOf(state: CrProgressState, mode: WriteMode): string {
  return mode === 'restart'
    ? `recovery:${state.crId}:g${String(state.generation)}`
    : progressOpId(state, mode);
}

// The changes of a whole revision: a restart moves the generation first (`recoveryStarted`), then
// reserves its progress there, in the same write.
function changesOf(
  state: CrProgressState,
  mode: WriteMode,
  correlationId: string,
  reason: string | undefined,
): CrChange[] {
  const progress: CrChange = {
    kind: 'progressWritten',
    mode,
    state,
    at: new Date().toISOString(),
    correlationId,
    ...(reason !== undefined && { reason }),
  };
  return mode === 'restart'
    ? [{ kind: 'recoveryStarted', generation: state.generation, reason: 'restart' }, progress]
    : [progress];
}

function writtenOf(applied: CrApplied, title: string): CrProjectionWrite {
  const written = applied.view.progress;
  if (written === undefined)
    throw new CrProjectionConflictError('the store kept no progress for the write');
  const event = stateEventOf(applied);
  return {
    title,
    outcome: applied.outcome === 'repeated' ? 'idempotent' : 'applied',
    projection: progressProjectionOf(written),
    ...(event !== undefined && { event }),
  };
}

// After another fact moved the version: the workflow's ops still apply only to the progress they
// were taken from.
function assertOpsStillApply(changes: readonly CrChange[], progress: CrProgressState | null): void {
  for (const change of changes) {
    if (change.kind !== 'progressAdvanced') continue;
    if (progress?.generation === change.from.generation && progress.seq === change.from.seq)
      continue;
    throw new CrProgressStaleError(
      change.kind,
      progress ?? { generation: -1, seq: -1 },
      'the progress moved since the workflow read it',
    );
  }
}
