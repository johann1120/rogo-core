// One plain sentence per activity type — "what does this step actually do",
// shown under the card title by `PanelHeader` (activity-cards-rework Phase
// 0, rule 6: "Say what the activity is").
//
// The source of truth for which types exist is `ACTIVITY_TYPES` in
// `apps/api/src/change-requests/core/activities/activity-types.ts` — an API-only file the
// web app cannot import across the onion boundary, so this mirrors its LIVE
// types by name. A type this map does not know (a custom workflow
// definition, or a dead type: the registry's `*_l4`/`*_l5` variants, and
// `request_intake`, whose step a CR made before stage 2's chunk 4c still
// shows on its rail) renders no role line rather than a guess.

const ACTIVITY_ROLE = new Map<string, string>([
  ['design_triage', 'Decides how much design work this change needs before any is done.'],
  [
    'solution_architect',
    'Writes the high-level design: the components, where each lands, and how each requirement is met.',
  ],
  ['design_review_l1', 'Reviews the design for soundness at assurance level 1.'],
  ['design_review_l2', 'Reviews the design for soundness at assurance level 2.'],
  ['design_review_l3', 'Reviews the design for soundness at assurance level 3.'],
  [
    'detailed_design',
    'Details the approved high-level design file by file, each with the areas it lands in.',
  ],
  ['detailed_design_review_l1', 'Reviews the detailed design at assurance level 1.'],
  ['detailed_design_review_l2', 'Reviews the detailed design at assurance level 2.'],
  ['detailed_design_review_l3', 'Reviews the detailed design at assurance level 3.'],
  ['design_review_security', 'Checks the design for security risk.'],
  ['design_review_ops', 'Checks the design for operational risk — deploys, rollbacks, on-call.'],
  ['design_review_cost', 'Checks the design for running-cost and infrastructure spend.'],
  ['planning_triage', 'Slices the design into phases that can each ship on their own.'],
  ['release_planner', "Puts the detailed design's files into phases a developer can pick up."],
  ['plan_review_l1', 'Reviews the release plan for soundness at assurance level 1.'],
  ['plan_review_l2', 'Reviews the release plan for soundness at assurance level 2.'],
  ['plan_review_l3', 'Reviews the release plan for soundness at assurance level 3.'],
  [
    'phase_planner',
    "Lays out this phase's steps from the approved plan — the plan the developer follows.",
  ],
  ['developer', 'Implements the phase plan in the worktree and reports the files it touched.'],
  [
    'code_review_l1',
    "Reviews the phase's diff for defects at assurance level 1, and may fix what it finds.",
  ],
  [
    'code_review_l2',
    "Reviews the phase's diff for defects at assurance level 2, and may fix what it finds.",
  ],
  [
    'code_review_l3',
    "Reviews the phase's diff for defects at assurance level 3, and may fix what it finds.",
  ],
  ['refutation', 'Tries to reproduce each finding for real before it reaches the developer.'],
  [
    'answer_review_questions',
    "Answers the reviewers' questions from the work as it stands, before their verdict.",
  ],
  ['cr_reviewer', 'Reviews the whole change against the requirements before the PR.'],
  ['local_verification', "Runs the project's own checks against the phase's changes."],
  ['remote_ci', 'Runs the change through remote CI before it merges.'],
  [
    'phase_committer',
    "Commits the phase's work on the CR branch and checks it against the code map.",
  ],
  ['phase_closer', 'Closes out the phase once its commit is in.'],
  ['cr_closer', 'Opens or updates the pull request once every phase is closed.'],
]);

// `undefined` for an unknown activity type — `PanelHeader` renders no role
// line rather than a placeholder sentence that would be wrong for it.
export function activityRole(activityType: string): string | undefined {
  return ACTIVITY_ROLE.get(activityType);
}

// The full set this file covers — exported so the spec can assert coverage
// against it without hardcoding the list twice.
export function knownActivityRoleTypes(): readonly string[] {
  return [...ACTIVITY_ROLE.keys()];
}
