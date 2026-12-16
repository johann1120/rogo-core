import type { CrProgressState } from '@rogo/api-schemas';

import { CR_STATE_MAX_BYTES } from '@rogo/api-schemas/cr-state-values';

import {
  assertCrState,
  CrStateSizeError,
  type CrStateTransitionContext,
  crStateBytes,
} from './assert.js';

// Leave space for an explicit error park and the bounded refusal record. An oversized candidate
// throws before it replaces the caller's valid state; evidence is bundled by its owning store.
export const CR_STATE_TRANSITION_RESERVE_BYTES = 4096;

export function mutateCrState(
  previous: CrProgressState,
  mutate: (candidate: CrProgressState) => void,
  context: CrStateTransitionContext = {},
): CrProgressState {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- Temporal's sandbox has JSON, not the host structuredClone global.
  const candidate = JSON.parse(JSON.stringify(previous)) as CrProgressState;
  mutate(candidate);
  if (JSON.stringify(candidate) === JSON.stringify(previous)) return previous;
  candidate.seq = candidate.generation === previous.generation ? previous.seq + 1 : 0;
  assertCrState(candidate, previous, context);
  const limit = CR_STATE_MAX_BYTES - CR_STATE_TRANSITION_RESERVE_BYTES;
  const bytes = crStateBytes(candidate);
  if (
    bytes >= limit &&
    candidate.park?.kind !== 'error' &&
    candidate.lifecycle.kind !== 'terminal'
  ) {
    throw new CrStateSizeError(bytes, limit);
  }
  return candidate;
}
