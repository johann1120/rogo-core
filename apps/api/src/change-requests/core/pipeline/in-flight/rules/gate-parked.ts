// Rule 6: a review gate ran out of cycles, or phase completion found blocked
// or unreadable developer statuses. These parks can be explicitly accepted; a gate step that failed any other way (a crash, a validator with
// no verdict) parks with its gate named too and is `step_failed`. Told apart
// by the event right before the park (`LastPark.ranOutOfCycles`).

import { gateStep } from '../current-step.js';

import type { Rule } from './rule.js';

// A gate park whose cause is a person's (`not_converging`: the gate asks the person whether to
// revise again, override or redo — verified-review-cycle 8.2) waits on a person: it is theirs,
// never a failed step (_plans/next-actions.md 4.3).
export const gateParked: Rule = ({ cr, park, names }) => {
  if (cr.status !== 'blocked' || cr.tickets.length > 0) return null;
  if (park?.gate === null || park?.gate === undefined) return null;
  const persons = cr.projection?.state.park?.cause.kind === 'person';
  if (!park.ranOutOfCycles && park.gate.closer === undefined && !persons) return null;
  const gate = gateStep(cr, park.gate, park.stepIndex);
  const gateLabel =
    park.gate.closer === undefined
      ? (gate?.label ?? names.get(park.gate.producer) ?? park.gate.producer)
      : 'Phase completion';
  return {
    state: persons ? 'yours' : 'stuck',
    attention: {
      kind: 'gate_parked',
      reason: park.reason,
      gateLabel,
      parkedBecause: becauseOf(persons, park.gate.closer !== undefined),
      producer: park.gate.producer,
    },
    since: park.at,
  };
};

function becauseOf(persons: boolean, closer: boolean): 'person' | 'closer' | 'exhausted' {
  if (persons) return 'person';
  return closer ? 'closer' : 'exhausted';
}
