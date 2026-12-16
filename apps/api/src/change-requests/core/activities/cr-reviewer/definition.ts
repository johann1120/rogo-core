// The cr_reviewer activity type, declared in code (doc-catalog decision
// 2026-09-01) — see `activity-types.ts` for the registry contract.

import { upstreamProducersOf } from '../../doer-reviewer/gate-rows.js';
import type { PriorOutputPromptView } from '../../domain/prior-output.js';
import { LEVELS } from '../../levels/levels.js';
import type { ActivityTypeDefinition } from '../definition.js';
import { developerLevel } from '../developer/level.js';

// The doers whose obligation lists the final review attests, by the declarations: the developer's
// level — every phase's delivery, which it aggregates (plan-review-on-the-shared-doer-reviewer-base
// 5.5) — and every level that level builds on, root first (the designs, the plan).
const ATTESTED_DOERS: readonly string[] = [
  ...upstreamProducersOf(developerLevel, LEVELS),
  developerLevel.doer,
];

// How each attested doer reads in this prompt: its answers only — its list is in the documents
// block ("Obligations you attest"), the rest of its work the CR's documents.
const ANSWERS_ONLY: PriorOutputPromptView = { payload: [], hoisted: ['documentConformance'] };

export const crReviewer: ActivityTypeDefinition = {
  type: 'cr_reviewer',
  displayName: 'CR Reviewer',
  mode: 'agent',
  role: 'reviewer',
  outputShape: 'structured',
  structuredContract: 'cr_review@1',
  stage: 'close',
  live: true,
  // The whole-CR reviewer: same reviewer contract as the per-phase ones.
  leadBlocks: ['deliver-by-submitting.md'],
  promptBlocks: [
    'severity.md',
    // The review protocol's finding rules (design-review-convergence 8.3); its threads went
    // (obligation-list-review-and-scoped-revision 5.4).
    'review-findings.md',
    'grounding.md',
    'rogo-files.md',
    'parallel-tools.md',
    'deliverable-length.md',
    'lists-not-paragraphs.md',
  ],
  contextRequirements: [
    { kind: 'documents', mode: 'pinned' },
    { kind: 'requirements_doc' },
    { kind: 'design_doc' },
    { kind: 'plan_doc' },
    // The scope verdict travels here as EVIDENCE (code-map R5.6): "12 files in
    // `request-intake`, 2 in `api-schemas` which this CR did not name". The
    // reviewer decides whether that is a problem — it is not a gate.
    { kind: 'prior_output', activity_type: 'phase_committer', required: false },
    // The final-review fix's functional area check (final-review-sends-fixes-to-developer 2.4): a
    // developer run at change-request scope commits its own fix and records the check, which is
    // newer than any phase commit's. Only the check: its answers are not a list this attests.
    //
    // Named by its side of the gate, never by its activity type (plan-review-on-the-shared-doer-
    // reviewer-base 5.2, as code review's): the final gate's producer, off the run's frozen row —
    // the developer, whose CR-scope run is the fix.
    {
      kind: 'prior_output',
      of: 'reviewed',
      required: false,
      cr_level: true,
      fields: ['functionalAreaCheck'],
    },
    { kind: 'prior_output', activity_type: 'request_intake', required: false },
    // For the assumptions Rogo adopted on the requester's behalf
    // (pipeline-efficiency #13): the brief lists them for this reviewer to
    // check the change against, and final-review.md lists them for the
    // requester. Optional: a CR whose design stage never ran has none.
    { kind: 'prior_output', activity_type: 'design_triage', required: false },
    // The doers whose obligation lists this review attests, as a union
    // (design-review-convergence 7.6): the design, the plan, and EVERY phase's developer —
    // each phase under its own key (`developer@phase-<n>`), so its list and its attestations
    // stay that phase's. Optional: a CR whose stage never ran has no list from it. By their sides
    // of the final gate, off its frozen row: the doers its level builds on (`upstream`, root
    // first), then every phase's delivery of its producer (`reviewed`, per phase) — each phase's
    // by the exact id the workflow handed the aggregate (5.5).
    { kind: 'prior_output', of: 'upstream', required: false },
    { kind: 'prior_output', of: 'reviewed', required: false, per_phase: true },
  ],
  // The scope verdict reaches the prompt once, as the "Scope of this change"
  // section rendered from it — not again as its per-file JSON (32 KB on CR-3's
  // first phase) under the prior outputs (pipeline-efficiency #11).
  priorOutputPrompt: {
    phase_committer: {
      payload: [],
      hoisted: ['summary', 'sha', 'branch', 'committed', 'coherenceBreaches'],
    },
    // The triage reaches this prompt only as its adopted assumptions, rendered
    // by the contract's brief; the rest of the verdict is the design stage's.
    design_triage: { payload: [], hoisted: [] },
    // The doers reach this prompt as their answers only; their lists are in the documents block
    // ("Obligations you attest"), the rest of their work as the CR's documents.
    ...Object.fromEntries(ATTESTED_DOERS.map((doer) => [doer, ANSWERS_ONLY])),
  },
  // Every phase's files in the plan file: a path-scoped document reaches the
  // whole-CR review when the plan touched its paths (pipeline-efficiency #12a).
  documentPaths: 'plan',
  // The last review before the change lands: it reviews a branch the target branch merges into,
  // else the CR parks as a merge conflict (_plans/merge-conflict-with-main.md 1.6).
  needsMergeableBase: true,
  // The final gate judges whether the CR delivered what it said it would —
  // process and paper trail, plus whether the tests back the claim.
  concerns: ['process', 'documentation', 'testing'],
};
