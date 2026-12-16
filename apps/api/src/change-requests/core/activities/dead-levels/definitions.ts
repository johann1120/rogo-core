// The dead activity types: seeded rows with no caller — no workflow step or
// gate ever runs them, marked `live: false` so document routing, role
// expansion and the global-assignment check skip them.
//
// `*_l2` / `*_l3` became real reviewers in review-levels Phase 5;
// `*_l4` / `*_l5` and `development_resolver_l2..l5` were deleted in Phase 7 —
// they were the fake rungs of a ladder whose levels are now a property of the
// change rather than a number in a name, and keeping them seeded only made
// the registry lie about what the pipeline can do.
//
// `development_resolver_l1` survives because it is the one the plan did not
// name: it has a prompt and a deliverable spec, and nothing has yet decided
// whether the resolver is a role this pipeline keeps.
//
// `request_intake` left the CR workflow in stage 2's chunk 4h
// (_plans/initiatives-and-epics/detailed-design-stage2.md): change request
// intake runs outside the CR (`cr_intake`) and the CR arrives with its
// result. The type stays as the name of the record that result is written
// under — every step after intake reads it — and keeps its contract, which
// is the shape of that record (`requestIntakeOutput`).
//
// The old review flow's activities went with it
// (_plans/obligation-list-review-and-scoped-revision.md, Phase 5): the design
// gate's three concern lenses (`design_review_security`, `_ops`, `_cost`; one
// reviewer per level replaced them), the doer's answer run to a reviewer's
// questions (`answer_review_questions`) and the L3 refuter (`refutation`). No
// gate runs them, and a migration deleted their assignments
// (`..._retire_old_review_flow_activities`); their `Activity` rows stay,
// because past CRs' records name them. A lens keeps its contract id: its past
// records are design reviews and still read through `design_review@1`. The
// answer run's and the refuter's contracts are gone, so theirs is dropped —
// their records carry the contract they were written under on the record.

import type { ActivityTypeDefinition } from '../definition.js';

function dead(
  type: string,
  displayName: string,
  role: 'reviewer' | 'coder' | 'analyst',
  outputShape: 'review_decision' | 'code_change' | 'structured',
  // Where the type sat and the contract its records were written under, for a type that had them.
  was: { stage?: ActivityTypeDefinition['stage']; structuredContract?: string } = {},
): ActivityTypeDefinition {
  return {
    type,
    displayName,
    mode: 'agent',
    role,
    outputShape,
    stage: was.stage ?? 'implementation',
    ...(was.structuredContract !== undefined && { structuredContract: was.structuredContract }),
    live: false,
    contextRequirements: [],
    concerns: [],
  };
}

// A design review's concern lens, retired with the old review flow.
function deadLens(type: string, displayName: string): ActivityTypeDefinition {
  return dead(type, displayName, 'reviewer', 'structured', {
    stage: 'design',
    structuredContract: 'design_review@1',
  });
}

const requestIntake: ActivityTypeDefinition = {
  type: 'request_intake',
  displayName: 'Request Intake',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'document',
  stage: 'intake',
  live: false,
  structuredContract: 'request_intake@1',
  contextRequirements: [],
  concerns: [],
};

// The CR assistant's activity, retired when "Ask about this CR" became an Ask
// (_plans/intake-reruns-and-ask-about-intake.md, 4.4): its sessions run under `assist`, and a
// migration moved its assignments and conversation rows there (`..._assist_replaces_cr_assist`).
// Its row stays, as every retired type's does.
const crAssist: ActivityTypeDefinition = {
  type: 'cr_assist',
  displayName: 'CR Assist',
  mode: 'agent',
  role: 'analyst',
  outputShape: 'document',
  stage: 'close',
  live: false,
  contextRequirements: [],
  concerns: [],
  hostedOnly: true,
};

export const DEAD_ACTIVITY_TYPES: ActivityTypeDefinition[] = [
  dead('development_resolver_l1', 'Development Resolver L1', 'coder', 'code_change'),
  requestIntake,
  deadLens('design_review_security', 'Design Review — Security'),
  deadLens('design_review_ops', 'Design Review — Operations'),
  deadLens('design_review_cost', 'Design Review — Cost'),
  dead('refutation', 'Refutation (L3)', 'reviewer', 'structured'),
  dead('answer_review_questions', 'Answer review questions', 'analyst', 'structured'),
  crAssist,
];
