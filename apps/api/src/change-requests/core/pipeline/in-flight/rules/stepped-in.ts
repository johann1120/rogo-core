// A person stepped into a running step and has not carried on
// (_plans/mvp-rework/04-join-any-session.md, "In-flight"): theirs (`yours`, there is no waiting
// state), with who and since when, until the step-in is older than the overdue wait — then it is
// listed under Stuck, so a forgotten one surfaces. Shaped as `paused`. Its facts come from
// `step_ins`: the rule facts carry no step-in otherwise.

import { type Rule, stepSince } from './rule.js';

export const steppedIn: Rule = (facts) => {
  const { cr, now, thresholds } = facts;
  if (cr.status !== 'stepped_in') return null;
  const stepIn = cr.stepIn ?? null;
  const since = stepIn?.since ?? stepSince(facts);
  const forMs = Math.max(0, now.getTime() - since.getTime());
  const identity = {
    stepInId: stepIn?.id ?? '',
    by: stepIn?.by ?? '',
    conversationId: stepIn?.conversationId ?? null,
  };
  if (forMs < thresholds.waitOverdueMs) {
    return {
      state: 'yours',
      attention: { kind: 'stepped_in', ...identity, since: since.toISOString() },
      since,
    };
  }
  return {
    state: 'stuck',
    attention: { kind: 'stepped_in_long', ...identity, steppedInForMs: forMs },
    since,
  };
};
