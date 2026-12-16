// Rule 2: Temporal's workflow task keeps failing — the run cannot replay its
// own history against the current code, so signals are accepted and never
// executed. Nothing a signal does clears it: the redo from the step it is at
// stops the run and starts the next one on the current code
// (_plans/developer-loop-speed-and-judge-convergence.md 7.4), and the system
// status says why.

import type { WorkflowHealth } from '../../../../../shared/core/ports/WorkflowEngine.port.js';

import { type Rule, stepSince } from './rule.js';

/**
 * Whether a workflow's health says its task cannot replay: stuck past its first attempt. The one
 * condition, read by this rule and by the invariant monitor's sweep (`workflow.task.failing`).
 */
export function workflowCannotReplay(health: WorkflowHealth | null): health is WorkflowHealth {
  return health?.stuck === true && health.attempt > 1;
}

export const cannotReplay: Rule = (facts) => {
  const { health } = facts;
  if (!workflowCannotReplay(health)) return null;
  return {
    state: 'stuck',
    attention: {
      kind: 'cannot_replay',
      reason: health.reason,
    },
    since: stepSince(facts),
  };
};
