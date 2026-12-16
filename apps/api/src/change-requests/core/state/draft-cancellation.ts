import type { CrProgressState } from '@rogo/api-schemas';
import { AlreadyStartedError } from '../../../shared/core/domain/errors.js';
import { CrProjectionConflictError } from '../domain/cr-projection-error.js';
import { clearFor } from './clear.js';
import { canonicalJson } from './projection.js';

// Called while holding the same CR row lock as start admission and projection writes.
export function assertDraftCancellation(
  prior: CrProgressState,
  next: CrProgressState,
  startedBy: string | null | undefined,
): void {
  if (next.lifecycle.kind !== 'terminal' || next.lifecycle.outcome !== 'cancelled')
    throw new CrProjectionConflictError('draft cancellation requires a cancelled terminal state');
  if (startedBy != null) throw new AlreadyStartedError(next.crId);
  if (
    prior.lifecycle.kind === 'terminal' &&
    prior.lifecycle.outcome === 'cancelled' &&
    next.generation === prior.generation &&
    next.seq === prior.seq
  )
    return;
  if (
    prior.lifecycle.kind !== 'draft' ||
    next.generation !== prior.generation ||
    next.seq !== prior.seq + 1
  )
    throw new AlreadyStartedError(next.crId);
  const expected = clearFor(prior, {
    kind: 'terminal',
    outcome: 'cancelled',
    at: next.lifecycle.at,
    evidenceRefs: next.lifecycle.evidenceRefs,
    retiredParkRef: next.lifecycle.retiredParkRef,
  }).state;
  if (canonicalJson(expected) !== canonicalJson(next))
    throw new CrProjectionConflictError('draft cancellation changed unrelated checkpoint state');
}
