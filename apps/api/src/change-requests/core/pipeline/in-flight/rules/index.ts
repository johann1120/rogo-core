// The attention rules, in the order they are asked
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a): the first that
// answers wins. A new stuck reason is a module added to this list; nothing
// else changes.
//
// The order is the design's: an outage holds before anything is called stuck;
// a pause is the person's before their ticket; a person's step-in after a
// pause and before a ticket (04-join-any-session); a ticket is theirs before any
// park; a session cap before a spent gate before any other failure; and
// moving answers for everything else open. A merge conflict with the target
// branch comes after a session cap and before a spent gate
// (merge-conflict-with-main 3.4).

import { baseConflict } from './base-conflict.js';
import { cannotReplay } from './cannot-replay.js';
import { done } from './done.js';
import { draft } from './draft.js';
import { gateParked } from './gate-parked.js';
import { moving } from './moving.js';
import { notPickedUp } from './not-picked-up.js';
import { outage } from './outage.js';
import { paused } from './paused.js';
import { quiet } from './quiet.js';
import type { Rule, RuleFacts, RuleOutcome } from './rule.js';
import { sessionCapped } from './session-capped.js';
import { stepFailed } from './step-failed.js';
import { steppedIn } from './stepped-in.js';
import { ticket } from './ticket.js';

export const RULES: readonly Rule[] = [
  outage,
  cannotReplay,
  paused,
  steppedIn,
  ticket,
  sessionCapped,
  baseConflict,
  gateParked,
  stepFailed,
  draft,
  notPickedUp,
  quiet,
  done,
  moving,
];

export function decide(facts: RuleFacts): RuleOutcome {
  for (const rule of RULES) {
    const outcome = rule(facts);
    if (outcome !== null) return outcome;
  }
  // `moving` answers for anything; the list never runs out.
  return moving(facts);
}
