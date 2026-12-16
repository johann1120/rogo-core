import {
  type CrProgressState,
  type CrState,
  crProgressStateSchema,
  crStateSchema,
} from '@rogo/api-schemas';

import { CrProjectionConflictError } from '../domain/cr-projection-error.js';
import type { CrProgressProjection, CrStateProjection } from '../ports/CrStateReader.port.js';
import { assertCrState } from './assert.js';

// Validate external projection reads without pulling the wire schema into workflow code: a
// snapshot (`ICrStateReader`, its record ids derived) as a snapshot, a stored progress as one.
export function validatedCrProjection(crId: string, projection: CrStateProjection): CrState;
export function validatedCrProjection(
  crId: string,
  projection: CrProgressProjection,
): CrProgressState;
export function validatedCrProjection(
  crId: string,
  projection: CrProgressProjection,
): CrProgressState {
  const snapshot = crStateSchema.safeParse(projection.state);
  const state = snapshot.success ? snapshot.data : crProgressStateSchema.parse(projection.state);
  assertCrState(state);
  if (
    state.crId !== crId ||
    state.generation !== projection.generation ||
    state.seq !== projection.seq
  )
    throw new CrProjectionConflictError('stored projection identity does not match its state');
  return state;
}
