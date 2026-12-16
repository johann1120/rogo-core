import type { DraftStateView } from './contract.js';

const pending = new WeakMap<object, Promise<unknown>>();
// Budget callbacks run outside the tool stream. Serialize their whole mutation+write against
// accepted submits so a delayed nudge write cannot overwrite a newer accepted revision.
export async function serializeBudgetDraft<T>(
  state: DraftStateView,
  operation: () => Promise<T>,
): Promise<T> {
  if (state.budgetContinuation?.() === undefined) return await operation();
  const predecessor = pending.get(state) ?? Promise.resolve();
  const result = predecessor.catch(ignorePriorFailure).then(operation);
  pending.set(state, result);
  try {
    return await result;
  } finally {
    if (pending.get(state) === result) pending.delete(state);
  }
}

function ignorePriorFailure(): void {
  /* A failed write does not poison the next serialized mutation. */
}
