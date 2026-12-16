// A change request's progress as the store held it at an earlier version (_plans/one-cr-store.md,
// 9.5): folded from the outbox's applied changes — the last whole progress written and every
// checkpoint after it. What a commit's `state.json` export used to carry; the outbox holds every
// change, so the store answers it without one. Null when the changes hold no whole progress to
// start from (a change request whose progress was backfilled before the outbox, Phase 8).

import { type CrProgressState, crProgressStateSchema } from '@rogo/api-schemas';

import type { CrChange } from './changes.js';
import { applyProgressOps } from './progress-ops.js';

export function progressAfter(changes: readonly CrChange[]): CrProgressState | null {
  let state: CrProgressState | null = null;
  for (const change of changes) {
    if (change.kind === 'progressWritten') {
      state = crProgressStateSchema.parse(change.state);
    } else if (change.kind === 'progressAdvanced' && state !== null) {
      // The store applied it only from the progress it names; anything else is not this history.
      if (state.generation !== change.from.generation || state.seq !== change.from.seq) return null;
      state = crProgressStateSchema.parse(applyProgressOps(state, change.ops));
    }
  }
  return state;
}
