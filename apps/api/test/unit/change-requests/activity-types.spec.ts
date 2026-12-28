// The ACTIVITY_TYPES code registry (doc-catalog Phase 2). The first block
// pins `activitySeedRows()` byte-for-byte against the PRE-REFACTOR seed
// literals — copied here verbatim from `prisma/seed.ts` as it stood before
// the registry replaced them. That copy is the proof the refactor changed
// nothing the database sees; edit it only when a definition deliberately
// changes.
//
// Deliberate changes so far: doc-catalog Phase 3 added
// `{ kind: 'documents', mode }` to ten activities (resolve on design_triage,
// pinned on the rest); preview-deploy Phase 2 added a `prior_output` read to
// `cr_closer`; pipeline-efficiency #3 made `phase_planner` a system activity
// that reads no context; pipeline-efficiency #18 gave `request_intake` its
// request and fact sheet and `design_triage` its read scope; stage 2's chunk
// 4h took `request_intake`'s context away again when it became a dead type
// (no step runs it; it names the record a CR's intake result is written
// under); design-review-convergence 8.4 appended `answer_review_questions`;
// obligation-list-review-and-scoped-revision Phase 5 made the three design concern lenses, the
// refuter and the answer run dead types — no context, the refuter and the answer run without
// their contracts, which are gone. mvp-rework 07 (design split) appended `detailed_design` and its reviewers, and gave
// planning triage, the planner and the plan, code and final reviews its record to read
// (`required: false`). final-review-sends-fixes-to-developer 2.4 gave the final review the fix's
// functional area check (`cr_level`). The literals below carry them all, and each row says whether it is live
// (the seed fills no global assignment for a dead type).

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  ACTIVITY_TYPES,
  activitySeedRows,
  expandActivityKey,
  liveActivityTypes,
} from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { contextRequirementsSchema } from '../../../src/change-requests/core/domain/context-requirement-schema.js';
import { listStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import {
  findingBlock,
  PANEL_CONSOLIDATE_BLOCK,
} from '../../../src/change-requests/infrastructure/agents/execution/prompt-resolver.js';
import { PLATFORM_CONCERNS } from '../../../src/governance/core/document-driven-governance/vocabulary.js';

// apps/api/test/unit → repo root.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

// ── The pre-refactor seed literals, verbatim ─────────────────────────────

interface ActivitySeed {
  activityType: string;
  displayName: string;
  mode: 'agent' | 'system';
  role: string;
  outputShape: string;
  stage: string;
  structuredContract?: string;
}

// A review LEVEL reads exactly what its L1 sibling reads — the level changes
// the reviewer and the evidence bar, never the document set. Sharing the
// literal here is what keeps that true in the seeded rows too.
const DESIGN_REVIEW_CONTEXT = [
  { kind: 'documents', mode: 'pinned' },
  { kind: 'requirements_doc' },
  { kind: 'assessment_docs' },
  // mvp-rework 07 (design split): the high-level design's set, the detailed design left out.
  { kind: 'design_docs', exclude: ['detailed-design.md', 'detailed-review.md'] },
  { kind: 'prior_output', activity_type: 'design_triage' },
  { kind: 'prior_output', activity_type: 'solution_architect' },
];

// mvp-rework 07 (design split): the detailed design's reviewers read the triage and the detail,
// and the high-level design through its documents.
const DETAILED_DESIGN_REVIEW_CONTEXT = [
  { kind: 'documents', mode: 'pinned' },
  { kind: 'requirements_doc' },
  { kind: 'assessment_docs' },
  { kind: 'design_docs' },
  { kind: 'prior_output', activity_type: 'design_triage' },
  { kind: 'prior_output', activity_type: 'detailed_design' },
];

const PLAN_REVIEW_CONTEXT = [
  { kind: 'documents', mode: 'pinned' },
  { kind: 'requirements_doc' },
  { kind: 'assessment_docs' },
  { kind: 'design_docs' },
  { kind: 'plan_doc' },
  // 08: optional — a plan since computes its own uncovered requirement ids.
  { kind: 'prior_output', activity_type: 'planning_triage', required: false },
  { kind: 'prior_output', activity_type: 'release_planner' },
  { kind: 'prior_output', activity_type: 'request_intake' },
  { kind: 'prior_output', activity_type: 'solution_architect', required: false },
  { kind: 'prior_output', activity_type: 'detailed_design', required: false },
];

const CODE_REVIEW_CONTEXT = [
  { kind: 'documents', mode: 'pinned' },
  { kind: 'requirements_doc' },
  { kind: 'design_doc' },
  { kind: 'plan_doc' },
  { kind: 'phase_plan_doc' },
  { kind: 'source_files_in_phase' },
  // design-review-convergence 7.2 — the developer's record, whose obligation list it attests;
  // in-session-doer-validation 9.1 — the design's and the plan's, re-attested against the diff.
  // Named by their side of the gate since plan-review-on-the-shared-doer-reviewer-base 5.2: the
  // delivery under review and the levels it builds on, off the run's frozen gate row.
  { kind: 'prior_output', of: 'reviewed', required: false },
  { kind: 'prior_output', of: 'upstream', required: false },
  { kind: 'prior_output', activity_type: 'test_determination', required: false },
];

const CONTEXT_REQUIREMENTS: Record<string, unknown[]> = {
  design_triage: [
    { kind: 'documents', mode: 'resolve' },
    { kind: 'requirements_doc' },
    { kind: 'assessment_docs' },
    { kind: 'prior_output', activity_type: 'request_intake' },
    { kind: 'decision_memory' },
    // No `read_scope` (model-step-tools 9.5): the areas' files are asked for through `area_files`.
  ],
  solution_architect: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'assessment_docs' },
    { kind: 'prior_output', activity_type: 'design_triage' },
    { kind: 'decision_memory' },
    { kind: 'area_map' },
  ],
  test_determination: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'design_docs' },
    { kind: 'prior_output', activity_type: 'request_intake' },
    { kind: 'prior_output', activity_type: 'solution_architect' },
    { kind: 'prior_output', activity_type: 'detailed_design' },
    { kind: 'prior_output', activity_type: 'test_determination', required: false },
  ],
  planning_triage: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'assessment_docs' },
    { kind: 'design_docs' },
    { kind: 'prior_output', activity_type: 'request_intake' },
    // design_triage dropped: nothing in planning triage read it
    // (pipeline-efficiency #11).
    { kind: 'prior_output', activity_type: 'solution_architect', required: false },
    { kind: 'prior_output', activity_type: 'design_review_l1', required: false },
    { kind: 'prior_output', activity_type: 'detailed_design', required: false },
    { kind: 'decision_memory' },
  ],
  design_review_l1: DESIGN_REVIEW_CONTEXT,
  design_review_l2: DESIGN_REVIEW_CONTEXT,
  design_review_l3: DESIGN_REVIEW_CONTEXT,
  // mvp-rework 07 (design split): the high-level design's documents and record.
  detailed_design: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'assessment_docs' },
    { kind: 'design_docs' },
    { kind: 'prior_output', activity_type: 'design_triage' },
    { kind: 'prior_output', activity_type: 'solution_architect' },
    { kind: 'area_map' },
    { kind: 'decision_memory' },
  ],
  detailed_design_review_l1: DETAILED_DESIGN_REVIEW_CONTEXT,
  detailed_design_review_l2: DETAILED_DESIGN_REVIEW_CONTEXT,
  detailed_design_review_l3: DETAILED_DESIGN_REVIEW_CONTEXT,
  release_planner: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'assessment_docs' },
    { kind: 'design_docs' },
    { kind: 'prior_output', activity_type: 'request_intake' },
    // 08: optional until planning_triage retires; the planner reads every planning condition.
    { kind: 'prior_output', activity_type: 'planning_triage', required: false },
    { kind: 'prior_output', activity_type: 'solution_architect', required: false },
    { kind: 'prior_output', activity_type: 'detailed_design', required: false },
    { kind: 'prior_output', activity_type: 'test_determination', required: false },
    { kind: 'prior_output', activity_type: 'design_review_l1', required: false },
    { kind: 'prior_output', activity_type: 'design_review_l2', required: false },
    { kind: 'prior_output', activity_type: 'design_review_l3', required: false },
    { kind: 'prior_output', activity_type: 'detailed_design_review_l1', required: false },
    { kind: 'prior_output', activity_type: 'detailed_design_review_l2', required: false },
    { kind: 'prior_output', activity_type: 'detailed_design_review_l3', required: false },
    { kind: 'decision_memory' },
    // No `base_checks` (base-verification-runs-the-developer-gate-checks 2.5): a red base parks
    // the change request before its plan.
  ],
  plan_review_l1: PLAN_REVIEW_CONTEXT,
  plan_review_l2: PLAN_REVIEW_CONTEXT,
  plan_review_l3: PLAN_REVIEW_CONTEXT,
  developer: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'design_doc' },
    { kind: 'plan_doc' },
    { kind: 'phase_plan_doc' },
    { kind: 'source_files_in_phase' },
    // 15-functional-domain-gates: the CR's functional area list.
    { kind: 'functional_area_list' },
  ],
  code_review_l1: CODE_REVIEW_CONTEXT,
  code_review_l2: CODE_REVIEW_CONTEXT,
  code_review_l3: CODE_REVIEW_CONTEXT,
  cr_reviewer: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'design_doc' },
    { kind: 'plan_doc' },
    { kind: 'prior_output', activity_type: 'phase_committer', required: false },
    // final-review-sends-fixes-to-developer 2.4 — the final-review fix's functional area check.
    // By their side of the final gate since plan-review-on-the-shared-doer-reviewer-base 5.5/6.3:
    // its producer (`reviewed`) and the levels it builds on (`upstream`), off the run's frozen row
    // (`final-review-by-declaration.spec.ts` holds them equal to the names they replaced).
    {
      kind: 'prior_output',
      of: 'reviewed',
      required: false,
      cr_level: true,
      fields: ['functionalAreaCheck'],
    },
    { kind: 'prior_output', activity_type: 'request_intake', required: false },
    // pipeline-efficiency #13 — the assumptions Rogo adopted for the requester.
    { kind: 'prior_output', activity_type: 'design_triage', required: false },
    // design-review-convergence 7.6 — the doers whose lists it attests, as a union: every
    // developer phase under its own key.
    { kind: 'prior_output', of: 'upstream', required: false },
    { kind: 'prior_output', of: 'reviewed', required: false, per_phase: true },
  ],
  phase_committer: [
    { kind: 'prior_output', activity_type: 'request_intake', required: false },
    { kind: 'prior_output', activity_type: 'solution_architect', required: false },
  ],
  integration_review: [{ kind: 'prior_output', activity_type: 'preview_deploy', required: false }],
  // pipeline-efficiency #13 — the triage, for the assumptions Rogo adopted
  // for the requester, which the pull request body lists. (preview-deploy
  // Phase 2's integration_review directive is gone again, a deliberate change:
  // the workflow tells the closer its integration decision, and no record is
  // read for it — closer-lands-on-workflow-verdict 3.3.)
  cr_closer: [{ kind: 'prior_output', activity_type: 'design_triage', required: false }],
};

const ACTIVITIES: ActivitySeed[] = [
  {
    activityType: 'request_intake',
    displayName: 'Request Intake',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'document',
    stage: 'intake',
    // Phase 12 — the intake is a structured contract.
    structuredContract: 'request_intake@1',
  },
  {
    activityType: 'design_triage',
    displayName: 'Design Triage',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'design_triage@1',
  },
  {
    activityType: 'solution_architect',
    displayName: 'Solution Architect',
    mode: 'agent',
    role: 'designer',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'solution_design@1',
  },
  {
    activityType: 'design_review_l1',
    displayName: 'Design Review L1',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'design_review@1',
  },
  {
    activityType: 'design_review_l2',
    displayName: 'Design Review L2',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'design_review@1',
  },
  {
    activityType: 'design_review_l3',
    displayName: 'Design Review L3',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'design_review@1',
  },
  {
    activityType: 'design_review_security',
    displayName: 'Design Review — Security',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'design_review@1',
  },
  {
    activityType: 'design_review_ops',
    displayName: 'Design Review — Operations',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'design_review@1',
  },
  {
    activityType: 'design_review_cost',
    displayName: 'Design Review — Cost',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'design_review@1',
  },
  {
    activityType: 'planning_triage',
    displayName: 'Planning Triage',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'structured',
    stage: 'planning',
    structuredContract: 'planning_triage@1',
  },
  {
    activityType: 'release_planner',
    displayName: 'Planner',
    mode: 'agent',
    role: 'planner',
    outputShape: 'structured',
    stage: 'planning',
    structuredContract: 'release_plan@1',
  },
  {
    activityType: 'plan_review_l1',
    displayName: 'Plan Review L1',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'planning',
    structuredContract: 'plan_review@1',
  },
  {
    activityType: 'plan_review_l2',
    displayName: 'Plan Review L2',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'planning',
    structuredContract: 'plan_review@1',
  },
  {
    activityType: 'plan_review_l3',
    displayName: 'Plan Review L3',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'planning',
    structuredContract: 'plan_review@1',
  },
  {
    activityType: 'phase_planner',
    displayName: 'Phase Planner',
    // pipeline-efficiency #3 — renders plan.yaml's phase slice; no model.
    mode: 'system',
    role: 'planner',
    outputShape: 'document',
    stage: 'implementation',
  },
  {
    activityType: 'developer',
    displayName: 'Developer',
    mode: 'agent',
    role: 'coder',
    outputShape: 'structured',
    stage: 'implementation',
    structuredContract: 'developer@1',
  },
  {
    activityType: 'development_resolver_l1',
    displayName: 'Development Resolver L1',
    mode: 'agent',
    role: 'coder',
    outputShape: 'code_change',
    stage: 'implementation',
  },
  {
    activityType: 'code_review_l1',
    displayName: 'Code Review L1',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'implementation',
    structuredContract: 'code_review@1',
  },
  {
    activityType: 'code_review_l2',
    displayName: 'Code Review L2',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'implementation',
    structuredContract: 'code_review@1',
  },
  {
    activityType: 'code_review_l3',
    displayName: 'Code Review L3',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'implementation',
    structuredContract: 'code_review@1',
  },
  {
    activityType: 'refutation',
    displayName: 'Refutation (L3)',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'implementation',
  },
  {
    activityType: 'cr_reviewer',
    displayName: 'CR Reviewer',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'close',
    structuredContract: 'cr_review@1',
  },
  {
    activityType: 'local_verification',
    displayName: 'Local Verification',
    mode: 'system',
    role: 'verifier',
    outputShape: 'system_result',
    stage: 'implementation',
  },
  {
    activityType: 'remote_ci',
    displayName: 'Remote CI',
    mode: 'system',
    role: 'verifier',
    outputShape: 'system_result',
    stage: 'implementation',
  },
  {
    activityType: 'preview_deploy',
    displayName: 'Preview Deploy',
    mode: 'system',
    role: 'verifier',
    outputShape: 'system_result',
    stage: 'close',
  },
  {
    activityType: 'integration_review',
    displayName: 'Integration Review',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'review_decision',
    stage: 'close',
  },
  {
    activityType: 'phase_committer',
    displayName: 'Phase Committer',
    mode: 'system',
    role: 'committer',
    outputShape: 'system_result',
    stage: 'implementation',
  },
  {
    activityType: 'phase_closer',
    displayName: 'Phase Closer',
    mode: 'system',
    role: 'closer',
    outputShape: 'system_result',
    stage: 'implementation',
  },
  {
    activityType: 'cr_closer',
    displayName: 'CR Closer',
    mode: 'system',
    role: 'closer',
    outputShape: 'system_result',
    stage: 'close',
  },
  // Change request intake (stage 2, chunk 4e), appended so every row above
  // keeps its sortOrder.
  {
    activityType: 'cr_intake',
    displayName: 'Change Request Intake',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'document',
    stage: 'intake',
    structuredContract: 'cr_intake@1',
  },
  // Appended (_plans/cr-retro/run-analysis-service.md, 6.6 and 7.1).
  {
    activityType: 'run_analysis',
    displayName: 'Run Analysis',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'structured',
    stage: 'close',
    structuredContract: 'run_question@1',
  },
  {
    activityType: 'run_conversation',
    displayName: 'Run Conversation',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'document',
    stage: 'close',
  },
  // Appended (_plans/target-chat-and-attachments.md, 3.3).
  {
    activityType: 'target_chat',
    displayName: 'Target Chat',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'document',
    stage: 'close',
  },
  // Appended (_plans/merge-conflict-with-main.md, 2.1).
  {
    activityType: 'merge_resolution',
    displayName: 'Merge Conflict Resolution',
    mode: 'agent',
    role: 'coder',
    outputShape: 'structured',
    stage: 'close',
    structuredContract: 'merge_resolution@1',
  },
  // Appended (_plans/design-review-convergence.md, 8.4).
  {
    activityType: 'answer_review_questions',
    displayName: 'Answer review questions',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'structured',
    stage: 'implementation',
  },
  // Appended (_plans/mvp-rework/07-design-split.md).
  {
    activityType: 'detailed_design',
    displayName: 'Detailed Design',
    mode: 'agent',
    role: 'designer',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'detailed_design@1',
  },
  {
    activityType: 'detailed_design_review_l1',
    displayName: 'Detailed Design Review L1',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'detailed_design_review@1',
  },
  {
    activityType: 'detailed_design_review_l2',
    displayName: 'Detailed Design Review L2',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'detailed_design_review@1',
  },
  {
    activityType: 'detailed_design_review_l3',
    displayName: 'Detailed Design Review L3',
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: 'design',
    structuredContract: 'detailed_design_review@1',
  }, // Appended (_plans/mvp-rework/05-asking-the-person.md).
  {
    activityType: 'ask_judge',
    displayName: 'Ask Judge',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'document',
    stage: 'design',
  },
  // Appended (_plans/mvp-rework/11-rogo-toolsets.md, A4) — intended change: a change request's
  // assistant.
  {
    activityType: 'cr_assist',
    displayName: 'CR Assist',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'document',
    stage: 'close',
  },
  // Appended (_plans/dispatcher-keeps-work-moving.md 1.2) — intended change: Rogo's direct
  // questions run on the agent this activity's assignment names.
  {
    activityType: 'ask',
    displayName: 'Ask',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'document',
    stage: 'design',
  },
  // Appended (_plans/intake-reruns-and-ask-about-intake.md, 4.4) — intended change: every Ask's
  // session runs on the agent this activity's assignment names; `cr_assist` above is dead.
  {
    activityType: 'assist',
    displayName: 'Ask',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'document',
    stage: 'close',
  },
  // Appended (_plans/early-lint-and-lint-limits.md, Phase 4) — intended change: the repository's
  // checks on the base run as a system activity beside the design steps.
  {
    activityType: 'base_verification',
    displayName: 'Base Verification',
    mode: 'system',
    role: 'verifier',
    outputShape: 'system_result',
    stage: 'design',
  },
  {
    activityType: 'claim_verifier',
    displayName: 'Claim Verifier',
    mode: 'agent',
    role: 'verifier',
    outputShape: 'document',
    stage: 'implementation',
  },
  {
    activityType: 'test_determination',
    displayName: 'Test Determination',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'structured',
    stage: 'planning',
    structuredContract: 'test_determination@1',
  },
  {
    activityType: 'intake_needs',
    displayName: 'Intake Needs Writer',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'document',
    stage: 'intake',
  },
  {
    activityType: 'repository_question',
    displayName: 'Repository Question',
    mode: 'agent',
    role: 'analyst',
    outputShape: 'structured',
    stage: 'close',
    structuredContract: 'repository_question@1',
  },
];

// The seeded types no step runs (`dead-levels/definitions.ts`).
const DEAD = new Set([
  'request_intake',
  'development_resolver_l1',
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
  'refutation',
  'answer_review_questions',
  // intake-reruns-and-ask-about-intake 4.4: the CR assistant became an Ask (`assist`).
  'cr_assist',
]);

// ─────────────────────────────────────────────────────────────────────────

describe('activitySeedRows', () => {
  it('reproduces the pre-registry seed rows byte-for-byte, in seed order', () => {
    const expected = ACTIVITIES.map((a) => ({
      activityType: a.activityType,
      live: !DEAD.has(a.activityType),
      displayName: a.displayName,
      mode: a.mode,
      role: a.role,
      outputShape: a.outputShape,
      stage: a.stage,
      // The old seed fell back to `[]` when the record had no entry.
      contextRequirements: CONTEXT_REQUIREMENTS[a.activityType] ?? [],
      ...(a.structuredContract === undefined ? {} : { structuredContract: a.structuredContract }),
    }));
    expect(activitySeedRows()).toEqual(expected);
  });
});

describe('ACTIVITY_TYPES registry', () => {
  // 05-asking-the-person: `ask_judge`; 11-rogo-toolsets A4: `cr_assist` (39 → 41, live 32 → 34);
  // dispatcher-keeps-work-moving 1.2: `ask` (42, live 35); intake-reruns-and-ask-about-intake
  // 4.4: `assist` replaces `cr_assist`, which is dead (43, live 35); early-lint-and-lint-limits
  // Phase 4: `base_verification` (44, live 36); `claim_verifier` (45, live 37); test-determination
  // 2.1: `test_determination` (46, live 38); core-architect-tries-and-asks 2.1: `intake_needs`
  // (47, live 39).
  it('has exactly 48 definitions, 40 of them live', () => {
    expect(ACTIVITY_TYPES).toHaveLength(48);
    expect(liveActivityTypes()).toHaveLength(40);
    expect(
      ACTIVITY_TYPES.filter((def) => !def.live)
        .map((def) => def.type)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual([...DEAD].toSorted((a, b) => a.localeCompare(b)));
  });

  // Stage 2, chunk 4h: intake runs outside the CR, and `request_intake` is
  // only the name of the record its result is written under.
  it('request_intake is a dead type that keeps its contract', () => {
    expect(liveActivityTypes().map((def) => def.type)).not.toContain('request_intake');
    const def = ACTIVITY_TYPES.find((d) => d.type === 'request_intake');
    expect(def?.live).toBe(false);
    expect(def?.structuredContract).toBe('request_intake@1');
    expect(def?.contextRequirements).toEqual([]);
  });

  it('every definition has contextRequirements that parse through the schema', () => {
    for (const def of ACTIVITY_TYPES) {
      const parsed = contextRequirementsSchema.safeParse(def.contextRequirements);
      expect(parsed.success, `${def.type}: ${parsed.error?.message ?? ''}`).toBe(true);
    }
  });

  it('every concern token is a member of PLATFORM_CONCERNS', () => {
    const vocabulary = new Set(PLATFORM_CONCERNS);
    for (const def of ACTIVITY_TYPES) {
      for (const concern of def.concerns) {
        expect(vocabulary.has(concern), `${def.type}: unknown concern '${concern}'`).toBe(true);
      }
    }
  });

  it('every PLATFORM_CONCERNS entry is read by at least one live activity', () => {
    const covered = new Set(liveActivityTypes().flatMap((def) => def.concerns));
    for (const concern of PLATFORM_CONCERNS) {
      expect(covered.has(concern), `no live activity reads '${concern}'`).toBe(true);
    }
  });

  // admin-ui-execution-and-defaults Phase 0 — the Execution spine groups
  // every row by stage; a live type without one can't be placed.
  it('every live type has a stage', () => {
    const stages = ['intake', 'design', 'planning', 'implementation', 'close'];
    for (const def of liveActivityTypes()) {
      expect(stages, def.type).toContain(def.stage);
    }
  });
});

describe('expandActivityKey', () => {
  it('expands an exact live type to itself', () => {
    expect(expandActivityKey('developer')).toEqual(['developer']);
    expect(expandActivityKey('solution_architect')).toEqual(['solution_architect']);
  });

  it('expands a dead type to [] — recognized, but reaches nothing', () => {
    // `design_review_l2` used to be the example, then `design_review_l4`, and
    // review-levels Phases 5 and 7 made one live and deleted the other.
    expect(expandActivityKey('development_resolver_l1')).toEqual([]);
    expect(expandActivityKey('request_intake')).toEqual([]);
    // The old review flow's (obligation-list-review-and-scoped-revision Phase 5).
    expect(expandActivityKey('design_review_security')).toEqual([]);
    expect(expandActivityKey('refutation')).toEqual([]);
    expect(expandActivityKey('answer_review_questions')).toEqual([]);
  });

  it('does not recognize a deleted level at all', () => {
    // Deleted, not deprecated (Phase 7): a level is a property of the change
    // now, so `_l4` is not a token this system has an answer for.
    expect(expandActivityKey('design_review_l4')).toBeNull();
    expect(expandActivityKey('development_resolver_l3')).toBeNull();
  });

  it('expands a role to the LIVE types with that role only', () => {
    expect(expandActivityKey('reviewer')).toEqual([
      'design_review_l1',
      'design_review_l2',
      'design_review_l3',
      'detailed_design_review_l1',
      'detailed_design_review_l2',
      'detailed_design_review_l3',
      'plan_review_l1',
      'plan_review_l2',
      'plan_review_l3',
      'code_review_l1',
      'code_review_l2',
      'code_review_l3',
      'cr_reviewer',
      'integration_review',
    ]);
  });

  it('returns null for a token that is neither a type nor a role', () => {
    expect(expandActivityKey('wizard')).toBeNull();
    expect(expandActivityKey('')).toBeNull();
  });
});

// ── Prompt blocks (claude-5-prompt-alignment Phase 2) ────────────────────
//
// A declared block that is not on disk makes PromptResolver throw at RUN time
// — inside a Temporal activity, on a real CR. This catches it at `pnpm check`
// instead, which is the only place it is cheap.

// Both ends of the prompt come from the same library: `leadBlocks` are
// prepended, `promptBlocks` appended. Every rule below applies to both.
// Every registered contract's consolidator lead block (`consolidate.leadBlock`).
function consolidatorLeadBlocks(): string[] {
  registerActivityContracts();
  return listStructuredContracts().flatMap((contract) =>
    contract.consolidate === undefined ? [] : [contract.consolidate.leadBlock],
  );
}

function blocksOf(def: (typeof ACTIVITY_TYPES)[number]): string[] {
  return [...(def.leadBlocks ?? []), ...(def.promptBlocks ?? [])];
}

describe('promptBlocks', () => {
  const blocksDir = path.join(REPO_ROOT, '_docs', 'prompts', '_blocks');
  const onDisk = new Set(readdirSync(blocksDir).filter((f) => f.endsWith('.md')));
  it('every declared block exists in _docs/prompts/_blocks/', () => {
    const missing: string[] = [];
    for (const def of ACTIVITY_TYPES) {
      for (const block of blocksOf(def)) {
        if (!onDisk.has(block)) missing.push(`${def.type} → ${block}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('declares no block twice for one activity, at either end', () => {
    for (const def of ACTIVITY_TYPES) {
      const blocks = blocksOf(def);
      expect(new Set(blocks).size, `${def.type} repeats a block`).toBe(blocks.length);
    }
  });

  // A block the RUN puts in rather than the activity — a consolidator's lead, its contract's
  // `consolidate.leadBlock` (review-panels 3.4, design-panel row 6) — is used by the prompt
  // resolver, not declared; `panel-consolidate.md` is the review stand-in's.
  it("every contract's consolidator lead block is on disk", () => {
    expect(consolidatorLeadBlocks().filter((block) => !onDisk.has(block))).toEqual([]);
  });

  it('leaves no block in the library unused', () => {
    const declared = new Set([
      ...ACTIVITY_TYPES.flatMap((d) =>
        blocksOf(d).flatMap((block) => [
          block,
          findingBlock(block, 'reviewer'),
          findingBlock(block, 'doer'),
          findingBlock(block, 'tree_doer'),
        ]),
      ),
      ...consolidatorLeadBlocks(),
      PANEL_CONSOLIDATE_BLOCK,
    ]);
    expect([...onDisk].filter((f) => !declared.has(f))).toEqual([]);
  });

  // The submit contract is the one instruction that has to be read before the
  // model decides what to do at all (agent-submit-reliability-and-diagnosis
  // 3a/3b). A structured activity that appended it instead would be stating it
  // ~7 KB in, which is where `design_triage` had it when it wrote prose
  // instead of calling its submit tool.
  // A dead type is never prompted, so only the live ones are held to it.
  it('every live structured activity LEADS with the submit-contract block', () => {
    const missing = liveActivityTypes()
      .filter(
        (def) =>
          def.structuredContract !== undefined &&
          !(def.leadBlocks ?? []).includes('deliver-by-submitting.md'),
      )
      .map((def) => def.type);
    expect(missing).toEqual([]);
  });

  it('never appends a lead block — position is what it is for', () => {
    for (const def of ACTIVITY_TYPES) {
      expect(def.promptBlocks ?? []).not.toContain('deliver-by-submitting.md');
    }
  });
});
