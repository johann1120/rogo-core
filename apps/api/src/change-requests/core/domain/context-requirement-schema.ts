// Zod schema for the JSONB `Activity.context_requirements` column. Phase 4
// implements `requirements_doc | design_doc | plan_doc | phase_plan_doc`
// (all four are CR document reads); `source_files_in_phase` landed with the
// developer agent, `prior_output` with the design stage, and `read_scope`
// with the code map.

import { z } from 'zod';

export const contextRequirementSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('requirements_doc') }),
  z.object({ kind: z.literal('design_doc') }),
  z.object({ kind: z.literal('plan_doc') }),
  z.object({ kind: z.literal('phase_plan_doc') }),
  // The request-intake output set: every `assessment/*.md` under the CR docs
  // dir, referenced by path (functionality-map plan / request-intake §8.3).
  z.object({ kind: z.literal('assessment_docs') }),
  // The design-stage output set: every `design/*.md` under the CR docs dir,
  // referenced by path — same contract as `assessment_docs`.
  // `exclude`: file names under `design/` left out — the high-level design's reviewers read no
  // detailed design (_plans/mvp-rework/07-design-split.md).
  z.object({ kind: z.literal('design_docs'), exclude: z.array(z.string().min(1)).optional() }),
  // Relevant ACCEPTED decisions from `_rogo/decisions/` (design-stage req
  // §24): retrieved, so the analyst does not rediscover what the last CR
  // already settled. Paths plus one-line summaries, never full inlining.
  z.object({ kind: z.literal('decision_memory') }),
  z.object({ kind: z.literal('source_files_in_phase') }),
  // The only cross-activity data channel (design-stage machinery §3):
  // the declaring activity receives the named activity's persisted
  // outputData. `required` (default true) means a missing record throws —
  // the activity genuinely depends on it; `false` means the key is simply
  // absent (e.g. "the review verdict, if a revise cycle happened").
  //
  // A reviewer names the delivery it judges and the levels it builds on by their SIDE of its gate
  // instead (`of`, plan-review-on-the-shared-doer-reviewer-base 5.2): `reviewed` is the gate's
  // producer, `upstream` every doer its frozen row says the level builds on, root first — read off
  // the run's frozen gate row (`review-protocol/roster.ts` `gateDoersOf`), never a name. A
  // directive names an activity type or `of`, never both (`namedPriorOutputDirectives`).
  z.object({
    kind: z.literal('prior_output'),
    activity_type: z.string().optional(),
    of: z.enum(['reviewed', 'upstream']).optional(),
    required: z.boolean().default(true),
    // Every implementation phase's latest record of the type, each under its own key
    // (`<activity_type>@phase-<n>`, `phaseScopedKey`), instead of the CR's one latest record —
    // for a CR-level step that reads a phase-scoped producer across the whole CR (the final
    // reviewer attesting every developer phase's obligation list, design-review-convergence
    // 7.6). Absent: the one latest record, under the type itself.
    per_phase: z.boolean().optional(),
    // Only a record run at change-request scope (no phase), under `<activity_type>@cr`
    // (`crScopedKey`) — for a CR-level step that reads what a CR-level run of a phase-scoped type
    // recorded (the final reviewer reading the final-review fix's functional area check,
    // final-review-sends-fixes-to-developer 2.4). Absent: any record.
    cr_level: z.boolean().optional(),
    // Only these fields of the record's output; absent: all of it. A `cr_level` read of a doer
    // keeps its obligation list out of the reviewer's producers this way.
    fields: z.array(z.string()).optional(),
  }),
  // A DIRECTORY PREFIX, not a glob: the code map addresses code by folder,
  // so a scope narrows to a subtree. `''` or `'.'` means the whole scope.
  z.object({ kind: z.literal('read_scope'), prefix: z.string() }),
  // The code map itself, as a brief: every declared area with the folder it
  // governs (architect-grooms-the-code-map Phase 1). For the activity that
  // decides WHERE new code lives — the solution architect places every
  // component in an area, or proposes one. `read_scope` is the map applied
  // to this CR's areas; this is the whole map.
  z.object({ kind: z.literal('area_map') }),
  // The change request's functional area list (15-functional-domain-gates), as its document
  // `assessment/areas.md` renders it from the stored revisions: what the change involves, and the
  // new functional areas the coder creates. Inlined — it is short and binding.
  z.object({ kind: z.literal('functional_area_list') }),
  // Retired (_plans/base-verification-runs-the-developer-gate-checks.md 2.5): the Planner's section
  // for a red base (early-lint 3.6) — a red base now parks the change request before its plan.
  // Declared by no activity and gathered for none; kept only so an activity row seeded before the
  // retirement (`activity_types.context_requirements`, until the next seed rewrites it) still parses.
  z.object({ kind: z.literal('base_checks') }),
  // The repo's authored `_rogo` document catalog (doc-catalog Phase 3).
  // `resolve` compiles the catalog fresh and writes `documents-profile.json`
  // (design triage only); `pinned` reads that committed profile so every
  // downstream activity is scored against the same bytes.
  z.object({ kind: z.literal('documents'), mode: z.enum(['resolve', 'pinned']) }),
]);

export const contextRequirementsSchema = z.array(contextRequirementSchema);

export type ContextRequirement = z.infer<typeof contextRequirementSchema>;
