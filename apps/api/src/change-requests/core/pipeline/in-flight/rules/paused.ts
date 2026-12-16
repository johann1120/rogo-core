// Rule 3: a person paused it. Its own grey state, in neither list, until the
// pause is older than the overdue wait: then it is listed under Stuck, so a
// forgotten one surfaces (decided item 4).

import { type Rule, stepSince } from './rule.js';

//
// A change request waiting at its stop point reads `paused` too, but no person paused it
// (_plans/mvp-rework/10-cr-orchestration.md): it waits for its release into implementation, since
// it arrived — never Stuck, never Resume; its item's `stop` says so and the Release is its way on.
export const paused: Rule = (facts) => {
  const { cr, now, thresholds } = facts;
  if (cr.status !== 'paused') return null;
  const stoppedAt = cr.stop?.stoppedAt ?? null;
  if (stoppedAt !== null) return { state: 'paused', attention: null, since: stoppedAt };
  const since = cr.pausedAt ?? stepSince(facts);
  const pausedForMs = Math.max(0, now.getTime() - since.getTime());
  if (pausedForMs < thresholds.waitOverdueMs) return { state: 'paused', attention: null, since };
  return {
    state: 'stuck',
    attention: { kind: 'paused_long', pausedForMs },
    since,
  };
};
