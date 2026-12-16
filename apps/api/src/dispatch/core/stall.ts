// A stall (_plans/dispatcher-keeps-work-moving.md 5.4): work waits on the Dispatcher, nothing of
// the customer runs, and neither `next_to_run` nor `unblock_cr` could act — so nothing will move
// until a person does. Named by its one action: the first held root's, with the evidence it was
// decided on. Not a stall while a root only waits for what moves by itself (running work, the
// judge on the next pass). Pure.

import type { DispatchFacts } from './facts/facts.js';
import type { NextCandidate, NextToRunResult } from './ports/NextToRun.port.js';

export interface Stall {
  readonly customerId: string;
  // The root a person must act on.
  readonly changeRequestId: string;
  readonly display: string;
  // What the person must do, in words.
  readonly action: string;
  // What it was decided on: the root's state, what holds it, and the act it would take.
  readonly evidence: Readonly<Record<string, unknown>>;
}

// Whether a root needs a person: it escalates, needs approval, or waits for work a person holds
// or that is stuck (`unblock_cr` could not act on it this pass: the caller's `actedThisPass` and
// `pendingThisPass` count what it did or will do by itself).
function needsPerson(candidate: NextCandidate): boolean {
  if (candidate.action.kind === 'escalate' || candidate.approvalNeeded) return true;
  return (
    candidate.action.kind === 'wait' &&
    candidate.blockers.some((b) => b.kind === 'person_owned' || b.kind === 'stuck')
  );
}

// `actedThisPass`: the acts that move work (a pause does not); `pendingThisPass`: what
// `unblock_cr` waits to do by itself (a grace period, a backoff, a provider coming back).
export function stallOf(
  facts: DispatchFacts,
  next: NextToRunResult | null,
  actedThisPass: number,
  pendingThisPass = 0,
): Stall | null {
  if (next === null || next.candidates.length === 0) return null;
  if (actedThisPass > 0 || pendingThisPass > 0) return null;
  const running = facts.changeRequests.some((cr) => cr.ref.started && cr.ref.state === 'moving');
  if (running) return null;
  const roots = next.candidates.filter((c) => c.action.kind !== 'follow');
  if (roots.length === 0 || !roots.every((c) => needsPerson(c))) return null;
  const [first] = roots;
  if (first === undefined) return null;
  return {
    customerId: facts.customerId,
    changeRequestId: first.changeRequestId,
    display: first.display,
    action: first.why,
    evidence: {
      state: first.state,
      action: first.action,
      blockers: first.blockers,
      approvalNeeded: first.approvalNeeded,
      held: next.candidates.map((c) => c.display),
    },
  };
}
