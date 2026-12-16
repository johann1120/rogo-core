// What a run that did not succeed had done before it stopped (01-session-resume, Decision 4):
// its turns, usage and model requests, carried on the error it ended with.
//
// `HeadlessRunError` carries it for a run that died on its own. A run can also end on an error
// whose class must not change: a cancel or an interruption (`ActivityCancelledError`, named
// `AbortError` so Temporal reports the attempt cancelled), a domain refusal, a completion check
// that stopped the step. Those get their partial attached here, beside the error, never by
// wrapping it. Without it every such drive recorded 0 requests and 0 tokens (01's by-hand run,
// step 4) — the runs that most need measuring.

import { HeadlessRunError, type RunResult } from './HeadlessAgentRunner.port.js';

const attached = new WeakMap<object, RunResult>();

// The error, with what its run did attached; unchanged when there is nothing to attach.
export function withRunPartial<E>(error: E, partial: RunResult | null): E {
  if (partial !== null && error instanceof Error) attached.set(error, partial);
  return error;
}

// What the run did before it ended, wherever it sits in the error's cause chain; null when no
// error in it carries a partial (the run died before it did anything).
export function runPartialOf(error: unknown): RunResult | null {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    const partial = attached.get(current);
    if (partial !== undefined) return partial;
    if (current instanceof HeadlessRunError && current.partial !== null) return current.partial;
  }
  return null;
}
