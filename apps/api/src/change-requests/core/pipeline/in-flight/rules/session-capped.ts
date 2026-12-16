// Rule 5: a session ran out of its budget or its turns and parked the step.
// Before `gate_parked`: a session cap on a review step parks with the gate
// named too, and Resume, not Override, is what clears it.

import { SESSION_CAPPED_REASON } from '../../../domain/park.js';

import type { Rule } from './rule.js';

export const sessionCapped: Rule = ({ cr, park }) => {
  if (cr.status !== 'blocked' || cr.tickets.length > 0) return null;
  const reason = park?.reason;
  if (park === null || !reason?.startsWith(SESSION_CAPPED_REASON)) return null;
  return {
    state: 'stuck',
    attention: {
      kind: 'session_capped',
      reason,
    },
    since: park.at,
  };
};
