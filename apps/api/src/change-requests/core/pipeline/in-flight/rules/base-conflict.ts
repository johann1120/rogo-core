// Rule 5b: a merge conflict with the target branch parked the step
// (_plans/merge-conflict-with-main.md 3.4, Decision 4) — the merge check refused
// the final review or the close, or a redo's update from the target conflicted.
// Matched on the park reason, as the session cap's is: the check throws
// `Merge conflict with <target> in <files>` and the final review's gate prefixes
// it ("cr_reviewer produced no verdict: "), hence `includes`.
//
// After `session_capped` (whose reason starts with its own words, never these)
// and before `gate_parked` and `step_failed`: a refused validator parks with its
// gate named and is otherwise a `step_failed`, whose Resume meets the same
// conflict. Only the last park is read, so an ordinary park after a merge
// conflict is that park's.

import { BASE_CONFLICT_REASON } from '../../../domain/base-conflict.js';

import type { Rule } from './rule.js';

export const baseConflict: Rule = ({ cr, park }) => {
  if (cr.status !== 'blocked' || cr.tickets.length > 0) return null;
  const reason = park?.reason;
  if (park === null || !reason?.includes(BASE_CONFLICT_REASON)) return null;
  return {
    state: 'stuck',
    attention: {
      kind: 'base_conflict',
      // From "Merge conflict with" on: what parked it, without the gate's prefix.
      reason: reason.slice(reason.indexOf(BASE_CONFLICT_REASON)),
    },
    since: park.at,
  };
};
