// `planner.area-placement` — the plan creates every new and amended functional area on the CR
// functional area list as coder work (design-levels-adoption 1.3: the planner's functional area
// rules behind the check registry, unchanged; 15-functional-domain-gates 15.7): in exactly one
// phase, no later than the first phase that puts code in its folder, and that phase carries its
// map files. Told only, and only on a CR the list gates (`functional-area-rules.ts`).
//
// The findings are the planner's gate's, rendered there; the check only says what it found. Pure.

import type { Check, CheckResult } from '../../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../../doer-reviewer/check.js';
import type {
  FunctionalAreaPlanContext,
  FunctionalAreaPlanFinding,
} from '../functional-area-rules.js';
import { FUNCTIONAL_AREA_PLAN_RULES } from '../functional-area-rules.js';
import type { SubmitReleasePlanInput } from '../schema.js';

export const plannerAreaPlacementCheck: Check<
  SubmitReleasePlanInput,
  FunctionalAreaPlanContext,
  FunctionalAreaPlanFinding
> = {
  id: 'planner.area-placement',
  describe:
    'every new or amended functional area on the list is created in exactly one phase, no later than its first code, with its map files',
  mode: 'blocking',
  run: (delivery, context) => resultOf(delivery, context),
};

function resultOf(
  payload: SubmitReleasePlanInput,
  ctx: FunctionalAreaPlanContext,
): CheckResult<FunctionalAreaPlanFinding> {
  const findings = FUNCTIONAL_AREA_PLAN_RULES.map((rule) => rule(payload, ctx)).filter(
    (finding): finding is FunctionalAreaPlanFinding => finding !== null,
  );
  const flagged = new Map<string, string[]>();
  for (const finding of findings) {
    const ids =
      'ids' in finding
        ? finding.ids
        : finding.entries.map((entry) => entry.split(/[:\s]/)[0] ?? entry);
    flag(flagged, ids, finding.rule);
  }
  return {
    checkId: plannerAreaPlacementCheck.id,
    findings,
    items: itemsOf(
      'part',
      (ctx.functionalAreaList ?? [])
        .filter((entry) => entry.status !== 'existing')
        .map((entry) => entry.functionalAreaId),
      flagged,
    ),
  };
}
