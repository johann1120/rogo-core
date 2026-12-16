// What each reviewer at a gate owns, one line per reviewer type — and what each
// check a gate runs beside them covers (design-review-convergence 8.6).
//
// Every reviewer at a gate with more than one validator is shown who else runs
// this round with these lines (`review-protocol/roster.ts`), so a finding
// inside another running reviewer's scope is left to that reviewer. The level
// reviewers' lines are each prompt's own statement of its job. Pinned by
// `review-roster.spec.ts`: an edit here changes
// what every reviewer is told is someone else's ground, and every validator a
// default step table names must have a line here.
//
// Maps, not records: a lookup on an activity-type string into an object
// literal is an object-injection sink.
//
// Pure: no ports, no clock.

// A design gate's level reviewer: the obligation list
// (obligation-list-review-and-scoped-revision 1.1).
export const DESIGN_LEVEL_SCOPE =
  "the obligation list under **Obligations you attest**: each of the architect's answers " +
  'confirmed with what its locator shows, or disputed with what is missing — not the design ' +
  'beyond it';

// A plan gate's level reviewer, every level: the planner's obligation list.
export const PLAN_LEVEL_SCOPE =
  "the obligation list under **Obligations you attest**: each of the planner's answers " +
  'confirmed with what its locator shows, or disputed with what is missing — not the plan ' +
  'beyond it';

// A code gate's level reviewer, every level: the obligation list against the phase's diff — the
// developer's answers, and the design's and the plan's claims on this phase.
export const CODE_LEVEL_SCOPE =
  "the obligation list under **Obligations you attest**, against this phase's diff: the " +
  "developer's answers, and the design's and the plan's claims on this phase, each confirmed " +
  'with what its locator shows or disputed with what is missing — not the code beyond it';

// The detailed design's level reviewer (_plans/mvp-rework/07-design-split.md): the detailed
// designer's obligation list.
export const DETAILED_DESIGN_LEVEL_SCOPE =
  "the obligation list under **Obligations you attest**: each of the detailed designer's " +
  'answers confirmed with what its locator shows, or disputed with what is missing — not the ' +
  'detail beyond it, nor the high-level design its own reviewer vetted';

export const REVIEWER_SCOPE: ReadonlyMap<string, string> = new Map([
  ['design_review_l1', DESIGN_LEVEL_SCOPE],
  ['design_review_l2', DESIGN_LEVEL_SCOPE],
  ['design_review_l3', DESIGN_LEVEL_SCOPE],
  ['detailed_design_review_l1', DETAILED_DESIGN_LEVEL_SCOPE],
  ['detailed_design_review_l2', DETAILED_DESIGN_LEVEL_SCOPE],
  ['detailed_design_review_l3', DETAILED_DESIGN_LEVEL_SCOPE],
  ['plan_review_l1', PLAN_LEVEL_SCOPE],
  ['plan_review_l2', PLAN_LEVEL_SCOPE],
  ['plan_review_l3', PLAN_LEVEL_SCOPE],
  ['code_review_l1', CODE_LEVEL_SCOPE],
  ['code_review_l2', CODE_LEVEL_SCOPE],
  ['code_review_l3', CODE_LEVEL_SCOPE],
  [
    'cr_reviewer',
    'the change as one thing: what the per-phase reviews could not see — interactions between phases, a requirement satisfied nowhere, a seam where two phases met badly',
  ],
]);

// A check is a validator that runs a deterministic verification, not a read
// (`classifyValidator` calls it a verifier): it runs before the gate's
// reviewers, and they start only once every check passed.
export const CHECK_SCOPE: ReadonlyMap<string, { name: string; scope: string }> = new Map([
  [
    'local_verification',
    {
      name: 'local verification',
      scope: "the repository's own checks (lint, typecheck, tests) run against the worktree",
    },
  ],
]);

export function reviewerScope(activityType: string): string | null {
  return REVIEWER_SCOPE.get(activityType) ?? null;
}
