// An executor fenced on its subject's version (_docs/features/next-actions.md): it reads the
// subject's version again right before sending and refuses `stale` when it moved, so a change
// between the guard and the executor is refused at the mutation boundary; and a repeat of an
// execution already done in this process answers `done` again, sending nothing. Every subject's
// executors are built on it.

import type { ActionExecutor, ExecuteInput, ExecuteOutcome } from './ports.js';

export type Sent =
  | { status: 'done'; says: string; output?: unknown }
  | { status: 'refused'; reason: string };

const DONE_KEPT = 500;

export interface Fence<S> {
  // The subject's version now; null when it waits on nothing.
  currentVersion(id: string): Promise<string | null>;
  // Executions done in this process, shared by a subject's executors.
  done: Map<string, ExecuteOutcome>;
  send(input: ExecuteInput<S>): Promise<Sent>;
}

export function fencedExecutor<S>(fence: Fence<S>): ActionExecutor<S> {
  return {
    async execute(input) {
      const again = fence.done.get(input.executionId);
      if (again !== undefined) return again;
      const current = await fence.currentVersion(input.id);
      if (current !== input.snapshot.version)
        return { status: 'refused', code: 'stale', reason: 'It moved since it was offered.' };
      const sent = await fence.send(input);
      if (sent.status === 'refused')
        return { status: 'refused', code: 'refused_by_domain', reason: sent.reason };
      const outcome: ExecuteOutcome = {
        status: 'done',
        says: sent.says,
        ...(sent.output === undefined ? {} : { output: sent.output }),
      };
      fence.done.set(input.executionId, outcome);
      if (fence.done.size > DONE_KEPT) fence.done.delete(fence.done.keys().next().value ?? '');
      return outcome;
    },
  };
}
