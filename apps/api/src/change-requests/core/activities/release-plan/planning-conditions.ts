// The review conditions a plan places (_plans/mvp-rework/08-planner.md): every `checkAt: planning`
// condition the level's design reviewer and the level's detailed-design reviewer raised — one
// reviewer runs per level, so all six types are read and the ones that ran answer. Condition ids
// are free-form per reviewer, and `reviewConditions` drops their source, so each id is qualified
// by its reviewer's activity type: `design_review_l1:cond-1` and `detailed_design_review_l1:cond-1`
// are two conditions. A plan stored before 08 carries bare ids; nothing re-reads them. PURE.

import type { PriorOutputs, ReviewCondition } from '../../structured-contract/index.js';
import { reviewConditions } from '../../structured-contract/index.js';

export const PLANNING_CONDITION_REVIEWERS = [
  'design_review_l1',
  'design_review_l2',
  'design_review_l3',
  'detailed_design_review_l1',
  'detailed_design_review_l2',
  'detailed_design_review_l3',
] as const;

/** Every planning condition on record, each id as `<reviewer activity type>:<id>`. */
export function planningConditionsOf(priorOutputs: PriorOutputs): ReviewCondition[] {
  return PLANNING_CONDITION_REVIEWERS.flatMap((reviewer) =>
    reviewConditions(priorOutputs, reviewer, 'planning').map((condition) => ({
      id: `${reviewer}:${condition.id}`,
      condition: condition.condition,
    })),
  );
}
