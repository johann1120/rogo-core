// The rules of the workflow's progress (_plans/one-cr-store.md, 8.2), one per change of
// `changes-progress.ts`, listed in `apply.ts`'s `RULES`. What the state projection checked under its
// row lock is checked here, on the document the write is applied to:
//
//   - a progress is a valid `CrProgressState` (its schema and `assertCrState`);
//   - an older revision is stale (`CrProgressStaleError`): refused, and final for its writer — a
//     newer one was written since;
//   - a revision is written at the document's generation only, and moves on from the one before it
//     at that generation (a higher sequence); only a recovery restart starts the next generation
//     (`recoveryStarted` first, then the reserved progress at sequence 0);
//   - the workflow's ops apply only to the progress they were taken from (`from`).
//
// The same identity twice (one generation and sequence, two contents) is refused: a retried write
// is its operation id's receipt, never applied again.

import { type CrProgressState, crProgressStateSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { stationOfProgress } from '../../pipeline/in-flight/place-facts.js';
import { assertCrState } from '../../state/assert.js';
import type { CrChange } from './changes.js';
import type { ProgressChange } from './changes-progress.js';
import { CrChangeRefusedError, type CrDocument } from './document.js';
import { applyProgressOps } from './progress-ops.js';

type Change<K extends ProgressChange['kind']> = Extract<CrChange, { kind: K }>;

// A revision older than the document's: its writer is behind for good.
export class CrProgressStaleError extends CrChangeRefusedError {
  constructor(
    change: ProgressChange['kind'],
    readonly current: { readonly generation: number; readonly seq: number },
    why: string,
  ) {
    super(change, why);
    this.name = 'CrProgressStaleError';
  }
}

function identity(state: CrProgressState): string {
  return `generation ${String(state.generation)} sequence ${String(state.seq)}`;
}

function valid(kind: ProgressChange['kind'], value: unknown): CrProgressState {
  const parsed = crProgressStateSchema.safeParse(value);
  if (!parsed.success)
    throw new CrChangeRefusedError(kind, `not a progress: ${parsed.error.message.slice(0, 300)}`);
  try {
    assertCrState(parsed.data);
  } catch (error) {
    throw new CrChangeRefusedError(kind, `not a progress: ${errorMessage(error)}`);
  }
  return parsed.data;
}

// `next` moves on from `prior` at the document's generation.
function movesOn(
  kind: ProgressChange['kind'],
  doc: CrDocument,
  prior: CrProgressState,
  next: CrProgressState,
): void {
  if (
    next.generation < prior.generation ||
    (next.generation === prior.generation && next.seq < prior.seq)
  )
    throw new CrProgressStaleError(
      kind,
      prior,
      `${identity(next)} is older than ${identity(prior)}`,
    );
  if (next.generation === prior.generation && next.seq === prior.seq)
    throw new CrChangeRefusedError(kind, `${identity(next)} is written already`);
  if (next.generation !== prior.generation || next.generation !== doc.generation)
    throw new CrChangeRefusedError(
      kind,
      `generation ${String(next.generation)} is not authorized (document ${String(doc.generation)})`,
    );
}

function written(doc: CrDocument, state: CrProgressState, at: string): CrDocument {
  const arrivals = doc.view.reviewArrivals ?? [];
  const runId = doc.view.currentRunId ?? null;
  const priorState = doc.view.progress?.state;
  const entered =
    stationOfProgress(state) === 'final_review' &&
    (priorState === undefined || stationOfProgress(priorState) !== 'final_review');
  return {
    view: {
      ...doc.view,
      progress: { state, updatedAt: at },
      ...(entered
        ? { reviewArrivals: [...arrivals, { generation: state.generation, runId, at }] }
        : {}),
    },
    generation: doc.generation,
  };
}

// A stranded reset's draft: no progress before it, a draft at sequence zero, at the document's
// generation (its `recoveryStarted` moved it first).
function acceptReset(doc: CrDocument, prior: CrProgressState | null, state: CrProgressState): void {
  if (prior !== null) throw new CrChangeRefusedError('progressWritten', 'a progress exists');
  if (state.lifecycle.kind !== 'draft' || state.seq !== 0)
    throw new CrChangeRefusedError('progressWritten', 'a reset is a draft at sequence zero');
  if (state.generation !== doc.generation)
    throw new CrChangeRefusedError(
      'progressWritten',
      'a reset draft is at the document generation',
    );
}

// A recovery restart's reservation: the next generation at sequence zero, after the same write's
// `recoveryStarted` moved the document to it.
function acceptRestart(
  doc: CrDocument,
  prior: CrProgressState | null,
  state: CrProgressState,
): void {
  if (prior === null)
    throw new CrChangeRefusedError('progressWritten', 'no progress to restart from');
  if (
    state.seq !== 0 ||
    state.generation !== doc.generation ||
    prior.generation >= state.generation
  )
    throw new CrChangeRefusedError(
      'progressWritten',
      'a restart reserves the next generation at sequence zero',
    );
}

function progressWritten(doc: CrDocument, change: Change<'progressWritten'>): CrDocument {
  const state = valid(change.kind, change.state);
  const prior = doc.view.progress?.state ?? null;
  if (change.mode === 'reset') acceptReset(doc, prior, state);
  else if (change.mode === 'restart') acceptRestart(doc, prior, state);
  else {
    if (prior === null)
      throw new CrChangeRefusedError(
        change.kind,
        'progress not initialized; generation is not authorized',
      );
    movesOn(change.kind, doc, prior, state);
    if (change.mode === 'cancelDraft' && prior.lifecycle.kind !== 'draft')
      throw new CrChangeRefusedError(change.kind, 'only a draft is cancelled');
  }
  return written(doc, state, change.at);
}

function progressAdvanced(doc: CrDocument, change: Change<'progressAdvanced'>): CrDocument {
  const prior = doc.view.progress?.state ?? null;
  if (prior === null)
    throw new CrChangeRefusedError(
      change.kind,
      'progress not initialized; generation is not authorized',
    );
  if (prior.generation !== change.from.generation || prior.seq !== change.from.seq)
    throw new CrProgressStaleError(
      change.kind,
      prior,
      `taken from generation ${String(change.from.generation)} sequence ${String(change.from.seq)}, the progress is at ${identity(prior)}`,
    );
  let next: unknown;
  try {
    next = applyProgressOps(prior, change.ops);
  } catch (error) {
    throw new CrChangeRefusedError(change.kind, errorMessage(error));
  }
  const state = valid(change.kind, next);
  movesOn(change.kind, doc, prior, state);
  return written(doc, state, change.at);
}

type ProgressRules = {
  readonly [K in ProgressChange['kind']]: (
    doc: CrDocument,
    change: Extract<CrChange, { kind: K }>,
  ) => CrDocument;
};

export const PROGRESS_RULES: ProgressRules = { progressWritten, progressAdvanced };
