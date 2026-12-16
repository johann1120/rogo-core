// The design review's concern lenses — cost, security, operations — as past
// records name them.
//
// L2 and L3 once ran three single-concern design reviewers beside the level's
// own, picked per round by what the change touched (_plans/pipeline-efficiency.md
// #8). One reviewer per level replaced them, and the old review flow that picked
// them is gone (_plans/obligation-list-review-and-scoped-revision.md, 1.4 and
// 5.1): no gate runs a lens now, and their activity types are dead
// (`activities/dead-levels/definitions.ts`). What stays is the vocabulary a
// reader of a past CR needs — which lens a record's activity type reviewed for
// (`run-audit/checks/coverage.ts`).
//
// Pure: no ports, no clock, no zod.

export type ConcernLens = 'cost' | 'security' | 'ops';

export const CONCERN_LENSES: readonly ConcernLens[] = ['cost', 'security', 'ops'];

// The lens's reviewer activity. Spelled out rather than keyed: an indexed
// lookup on an activity-type string is an object-injection sink.
function lensActivityType(lens: ConcernLens): string {
  if (lens === 'cost') return 'design_review_cost';
  if (lens === 'security') return 'design_review_security';
  return 'design_review_ops';
}

// The lens an activity type reviewed for, or null for every other validator —
// the level reviewers included.
export function lensOf(activityType: string): ConcernLens | null {
  return CONCERN_LENSES.find((lens) => lensActivityType(lens) === activityType) ?? null;
}
