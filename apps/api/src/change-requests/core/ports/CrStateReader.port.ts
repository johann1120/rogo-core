import type { CrProgressState, CrState } from '@rogo/api-schemas';

import { CrProjectionConflictError } from '../domain/cr-projection-error.js';
import { assertCrState } from '../state/assert.js';
import { statusOf } from '../state/status.js';

// The workflow's progress as stored (`doc.progress`, one-cr-store 8.6): no record ids (8.4).
export interface CrProgressProjection {
  readonly state: CrProgressState;
  readonly generation: number;
  readonly seq: number;
  readonly updatedAt: string;
}

// The API's snapshot of it (8.5): the `CrState` shape, its record ids derived from the attempts'
// placement (`core/state/progress-records.ts`) — what every reader of a change request's state reads.
export interface CrStateProjection extends CrProgressProjection {
  readonly state: CrState;
}

// The status of a change request's progress as read (8.6: its CR store document's); refused when
// it has none — a change request with no progress cannot be read as having a status.
export function statusOfCrProjection(
  crId: string,
  projection: CrProgressProjection | null | undefined,
) {
  if (projection == null)
    throw new CrProjectionConflictError(`Change request ${crId} has no durable state projection`);
  assertCrState(projection.state);
  if (projection.state.crId !== crId)
    throw new CrProjectionConflictError('stored projection identity does not match its state');
  return statusOf(projection.state);
}

// The progress through the CR store (one-cr-store 8.6): `CrStoreStateProjection` over `ICrStore`.
export interface ICrStateReader {
  read(crId: string): Promise<CrStateProjection | null>;
  readMany(crIds: readonly string[]): Promise<CrStateProjection[]>;
}

let impl: ICrStateReader | undefined;
export function registerCrStateReader(value: ICrStateReader): void {
  impl = value;
}
export function getCrStateReader(): ICrStateReader {
  if (impl === undefined) throw new Error('ICrStateReader not wired.');
  return impl;
}
export function resetCrStateReader(): void {
  impl = undefined;
}
