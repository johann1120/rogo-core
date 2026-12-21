import { z } from 'zod';
import { stopPointExplanationSchema } from '../change-requests/stop-point.js';

import { actionOfferSchema } from '../shared/next-actions.js';
import { workItemKindSchema } from '../work-tracking/work-items/work-item.js';
import { inFlightStateSchema } from './in-flight/state.js';
import { stationIdSchema } from './in-flight/stations.js';

// What the Dispatcher reports (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c): what
// runs next, what overlaps and what has gone out of date, each finding with its facts — what it
// proposes among them — and its offers, built on the api; the web turns facts into words
// (`components/dispatch/dispatchWords.ts`). Findings are derived on read and kept nowhere.

// A change request a finding names.
export const dispatchChangeRequestRefSchema = z.object({
  kind: z.literal('change_request'),
  id: z.uuid(),
  displayNumber: z.string(),
  title: z.string(),
  repositoryId: z.uuid(),
  repositoryName: z.string(),
  workItemId: z.uuid().nullable(),
  station: stationIdSchema,
  state: inFlightStateSchema,
  // Started: its branch is cut and its workflow runs, or its start has claimed it. A draft is not.
  // Started work holds a draft that overlaps it (_plans/functional-areas/
  // functional-area-hierarchy.md, Phase 5), until its merge is seen.
  started: z.boolean(),
});
export type DispatchChangeRequestRef = z.infer<typeof dispatchChangeRequestRefSchema>;

export const dispatchWorkItemRefSchema = z.object({
  kind: z.literal('work_item'),
  id: z.uuid(),
  displayNumber: z.string(),
  title: z.string(),
  workItemKind: workItemKindSchema,
});
export type DispatchWorkItemRef = z.infer<typeof dispatchWorkItemRefSchema>;

export const dispatchWorkRefSchema = z.discriminatedUnion('kind', [
  dispatchChangeRequestRefSchema,
  dispatchWorkItemRefSchema,
]);
export type DispatchWorkRef = z.infer<typeof dispatchWorkRefSchema>;

// What a permission is granted on (Phase 5, 5.4): the pair, earlier first, and what the person
// saw — the later one's declared functional areas, as they are now, sorted. A permission lapses
// when the later one's declared functional areas no longer equal these.
export const dispatchPermissionAskSchema = z.object({
  earlierChangeRequestId: z.uuid(),
  laterChangeRequestId: z.uuid(),
  declared: z.array(z.string()),
});
export type DispatchPermissionAsk = z.infer<typeof dispatchPermissionAskSchema>;

// One commit that landed on the default branch since a change request's basis, in the functional
// areas it declared or changed.
export const landedCommitSchema = z.object({
  // Its repository: the change request's own.
  repositoryId: z.uuid(),
  sha: z.string(),
  at: z.string(),
  subject: z.string(),
  // The Rogo change request whose merge it is; null: outside Rogo.
  changeRequest: z.object({ id: z.uuid(), displayNumber: z.string() }).nullable(),
  functionalAreas: z.array(z.object({ functionalAreaId: z.string(), files: z.number().int() })),
});
export type LandedCommit = z.infer<typeof landedCommitSchema>;

// The model's judgement of what landed, or why there is none yet.
export const judgementStatusSchema = z.enum([
  // Asked for, not answered yet.
  'pending',
  // A draft whose turn has not come: judged when it comes.
  'waits',
  // Past today's limit (`DISPATCH_JUDGE_MAX_PER_DAY`).
  'over_budget',
  'affects',
  'unaffected',
  'unsure',
  'failed',
  // No model is set for Ask (`ROGO_ASK_MODEL` and the purpose name none).
  'no_model',
]);
export type JudgementStatus = z.infer<typeof judgementStatusSchema>;

// The step a judgement asks to redo (_plans/mvp-rework/10-cr-orchestration.md, "Redo targets"): the
// design is two steps since the design split (07) — the high-level design (`solution_architect`)
// when the shape or the functional areas involved must change, the detailed design when only the
// files and how.
export const redoTargetSchema = z.enum([
  'brief',
  'high_level_design',
  'detailed_design',
  'plan',
  'implementation',
]);
export type RedoTarget = z.infer<typeof redoTargetSchema>;

// A stored or linked redo step as it reads now: an old `design` meant the whole design, its earliest
// step. Null for anything else.
export function readRedoTarget(value: unknown): RedoTarget | null {
  if (value === 'design') return 'high_level_design';
  const parsed = redoTargetSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

// What a finding proposes, as the finding's own facts (_plans/next-actions.md 8.1): the kind and
// the work it is on. Its buttons are its offers (`offers`, by the finding's key), built from these
// on the api (`dispatch/core/next-actions/finding.ts`); the web words a finding from its kind.
const proposalOnSchema = z.object({ changeRequestId: z.uuid() });
export const dispatchProposalSchema = z.discriminatedUnion('kind', [
  // Start a draft whose turn has come (through the chain when it has a work item).
  z.object({
    kind: z.literal('start'),
    changeRequestId: z.uuid(),
    workItemId: z.uuid().nullable(),
  }),
  // Release a change request waiting at its stop point into implementation
  // (_plans/mvp-rework/10-cr-orchestration.md).
  proposalOnSchema.extend({ kind: z.literal('release') }),
  // Pause the later-started of two running change requests that came to overlap, while the
  // Dispatcher is switched off.
  proposalOnSchema.extend({ kind: z.literal('pause') }),
  // Order the later one after the earlier, on the later one's work item.
  z.object({
    kind: z.literal('order'),
    workItemDisplay: z.string(),
    laterChangeRequestId: z.uuid(),
    earlierChangeRequestId: z.uuid(),
  }),
  // Redo a step of a started change request: the step the judgement names (null: a person
  // chooses), what the redo answers (`from`: the judgement, or the landed head), a note.
  proposalOnSchema.extend({
    kind: z.literal('redo'),
    step: redoTargetSchema.nullable(),
    from: z.string().nullable(),
    note: z.string().nullable(),
  }),
  // Rework an Epic's plan (9b), from the judgement.
  z.object({
    kind: z.literal('rework_plan'),
    epicDisplay: z.string(),
    judgementId: z.uuid().nullable(),
  }),
  proposalOnSchema.extend({ kind: z.literal('edit_brief') }),
  proposalOnSchema.extend({ kind: z.literal('edit_functional_areas') }),
  // Start intake on a work item.
  z.object({ kind: z.literal('start_intake'), workItemDisplay: z.string() }),
]);
export type DispatchProposal = z.infer<typeof dispatchProposalSchema>;

export const dispatchJudgementSchema = z.object({
  id: z.uuid().nullable(),
  status: judgementStatusSchema,
  reason: z.string().nullable(),
  redo: redoTargetSchema.nullable(),
  note: z.string().nullable(),
  at: z.string().nullable(),
});
export type DispatchJudgement = z.infer<typeof dispatchJudgementSchema>;

// What a change request was judged from: a commit, or a time when it has none.
export const dispatchBasisSchema = z.object({
  kind: z.enum(['base', 'brief', 'time']),
  sha: z.string().nullable(),
  at: z.string().nullable(),
});
export type DispatchBasis = z.infer<typeof dispatchBasisSchema>;

// ── out of date (R13) ──────────────────────────────────────────────────────

export const outOfDateSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('landed'),
    key: z.string(),
    changeRequest: dispatchChangeRequestRefSchema,
    basis: dispatchBasisSchema,
    landed: z.array(landedCommitSchema),
    judgement: dispatchJudgementSchema,
    proposes: dispatchProposalSchema.nullable(),
  }),
  // Its basis is not on the branch any more (history rewritten), or its repository has no
  // checkout: the Dispatcher says so rather than guessing.
  z.object({
    kind: z.literal('basis_unknown'),
    key: z.string(),
    changeRequest: dispatchChangeRequestRefSchema,
    basis: dispatchBasisSchema,
    why: z.enum(['no_such_commit', 'no_checkout']),
    proposes: dispatchProposalSchema.nullable(),
  }),
  z.object({
    kind: z.literal('plan_moved'),
    key: z.string(),
    changeRequest: dispatchChangeRequestRefSchema,
    version: z.number().int().positive(),
    what: z.string(),
    proposes: dispatchProposalSchema.nullable(),
  }),
  z.object({
    kind: z.literal('functional_area_gone'),
    key: z.string(),
    changeRequest: dispatchChangeRequestRefSchema,
    functionalAreaId: z.string(),
    proposes: dispatchProposalSchema.nullable(),
  }),
]);
export type OutOfDate = z.infer<typeof outOfDateSchema>;

// ── overlaps (R10) ─────────────────────────────────────────────────────────

export const overlapStrengthSchema = z.enum(['both_changed', 'one_changed', 'declared']);
export type OverlapStrength = z.infer<typeof overlapStrengthSchema>;

export const overlapFilesSchema = z.enum(['shared', 'none']);
export type OverlapFiles = z.infer<typeof overlapFilesSchema>;

export const overlapSchema = z.object({
  key: z.string(),
  a: dispatchWorkRefSchema,
  b: dispatchWorkRefSchema,
  repositoryId: z.uuid(),
  repositoryName: z.string(),
  // The functional areas where they meet, each pair once: `a`'s and `b`'s.
  functionalAreas: z.array(z.object({ a: z.string(), b: z.string() })),
  // They meet across repositories through one capability (chunk 10): its name, and `b`'s
  // repository. Null when both are in `repositoryId`.
  capability: z
    .object({ id: z.uuid(), name: z.string(), otherRepositoryName: z.string() })
    .nullable(),
  strength: overlapStrengthSchema,
  // Whether the two share a file (_plans/dispatcher-keeps-work-moving.md, 6.2), once both file
  // sets are known and complete and the two are in one repository: `shared`, at least one; `none`,
  // no file is in both — they share the functional area and no file, and the overlap holds
  // neither. Absent: unknown (either set unknown or incomplete, a work item, two repositories, or
  // an api before it) — it holds as the functional areas say.
  files: overlapFilesSchema.optional(),
  // Order the one less far along after the other; for two running ones that came to overlap,
  // with the Dispatcher switched off, pause the later-started (switched on, it pauses it itself).
  proposes: dispatchProposalSchema.nullable(),
  // The permission that would let them run together (`allow_together`): when the overlap holds one
  // of them — a draft that meets started work, or the later-started of two running ones — and no
  // permission covers it.
  permission: dispatchPermissionAskSchema.nullable(),
});
export type Overlap = z.infer<typeof overlapSchema>;

// ── next (R12) ─────────────────────────────────────────────────────────────

// Started work a held change request waits for (Phase 5): its functional areas meet started work
// with no permission to run beside it. Every one is listed, not the first.
export const dispatchWaitsForSchema = z.object({
  changeRequestId: z.uuid(),
  ref: dispatchChangeRequestRefSchema,
  // The held one's own functional areas where it meets this one.
  functionalAreas: z.array(z.string()),
  // What would let the held one run beside this one: the permission for the pair
  // (`allow_together`).
  permission: dispatchPermissionAskSchema,
});
export type DispatchWaitsFor = z.infer<typeof dispatchWaitsForSchema>;

// Why the Dispatcher does not start a draft whose turn has come: the switch is off, new work may
// not start, the hour's starts are made, it overlaps started work (`overlap`, with `waitsFor`),
// or its repository's code map cannot be trusted (`code_map_invalid`). The last two hold it
// whatever the switch; a person may still start it, warned.
export const dispatchHeldSchema = z.enum([
  'no_score',
  'overlap_degree',
  'predecessor_wait',
  'predecessor_ended',
  'switched_off',
  'no_new_work',
  'hourly_cap',
  'overlap',
  'code_map_invalid',
  'owner_hold',
  // Waiting at its stop point (_plans/mvp-rework/10-cr-orchestration.md): its repository already
  // implements `dispatcher.maxImplementing` change requests; what landed is not judged yet; its
  // design is to be redone (the Dispatcher redoes it, or a person); a person decides (its basis
  // cannot be read, its brief is out of date, or the Dispatcher's redos for it are spent).
  'implementation_cap',
  'design_pending',
  'design_redo',
  'person',
]);
export type DispatchHeld = z.infer<typeof dispatchHeldSchema>;

export const nextItemSchema = z.discriminatedUnion('kind', [
  // Its turn has come and it is not out of date.
  z.object({
    kind: z.literal('ready'),
    changeRequest: dispatchChangeRequestRefSchema,
    since: z.string(),
    // Why the Dispatcher did not start it (8); null when it would.
    held: dispatchHeldSchema.nullable(),
    // Held `overlap`: every piece of started work it waits for. Empty otherwise.
    waitsFor: z.array(dispatchWaitsForSchema),
    proposes: dispatchProposalSchema.nullable(),
  }),
  // Its turn has come, and running work also changes a functional area it touches, without
  // holding it: the two may run together, or the running one reached it only through hub files.
  z.object({
    kind: z.literal('ready_overlaps'),
    changeRequest: dispatchChangeRequestRefSchema,
    since: z.string(),
    with: dispatchWorkRefSchema,
    functionalAreas: z.array(z.string()),
    proposes: dispatchProposalSchema.nullable(),
  }),
  // Its turn has come, nothing holds it, and it is out of date, not judged `unaffected`. It
  // starts all the same (_plans/functional-areas/functional-area-hierarchy.md, 5.5: a draft
  // starts fresh, its branch cut at start), so `proposes` is its Start; what landed is
  // `advice` beside it — its brief's edit, or its Epic's rework.
  z.object({
    kind: z.literal('ready_out_of_date'),
    changeRequest: dispatchChangeRequestRefSchema,
    since: z.string(),
    // Why the Dispatcher did not start it (8); null when it would.
    held: dispatchHeldSchema.nullable(),
    judgement: dispatchJudgementSchema,
    proposes: dispatchProposalSchema.nullable(),
    advice: dispatchProposalSchema.nullable(),
  }),
  // Waiting at its stop point after its detailed design (_plans/mvp-rework/10-cr-orchestration.md):
  // ready to build once released. `held` says why the Dispatcher, switched on, has not released it
  // (null: it would); `waitsFor` is the implementing work an overlap waits for; `judgement` what
  // landed since its design, when anything did. `proposes` is the Release a person may send, warned
  // on an overlap; `redo` the design's redo when it is out of date.
  z.object({
    kind: z.literal('ready_to_build'),
    stopExplanation: stopPointExplanationSchema.optional(),
    changeRequest: dispatchChangeRequestRefSchema,
    since: z.string(),
    held: dispatchHeldSchema.nullable(),
    waitsFor: z.array(dispatchWaitsForSchema),
    judgement: dispatchJudgementSchema.nullable(),
    proposes: dispatchProposalSchema.nullable(),
    redo: dispatchProposalSchema.nullable(),
  }),
  // A work item To Do with nothing before it and no intake: Start intake.
  z.object({
    kind: z.literal('start_intake'),
    workItem: dispatchWorkItemRefSchema,
    since: z.string(),
    proposes: dispatchProposalSchema,
  }),
]);
export type NextItem = z.infer<typeof nextItemSchema>;

// ── what it did (8) ────────────────────────────────────────────────────────

export const dispatchActionKindSchema = z.enum([
  'shadow_release',
  'shadow_comparison',
  'start',
  'switched_on',
  'switched_off',
  // A running change request that came to overlap earlier work, paused; resumed once that work's
  // merge is seen (Phase 5, 1.10).
  'pause',
  'resume',
  // A change request parked because its step was interrupted (a worker restart), resumed through
  // the park's own Resume (_plans/mvp-rework/01-session-resume.md, Decision 8). Not `resume`.
  'resume_interrupted',
  // A change request waiting at its stop point, released into implementation; its design redone
  // because what landed made it out of date (_plans/mvp-rework/10-cr-orchestration.md).
  'release',
  'redo',
]);
// `pending`: a resume of an interrupted park is recorded before it is sent, then settled.
export const dispatchActionOutcomeSchema = z.enum(['done', 'refused', 'failed', 'pending']);

export const actedSchema = z.object({
  id: z.uuid(),
  kind: dispatchActionKindSchema,
  changeRequest: z.object({ id: z.uuid(), displayNumber: z.string() }).nullable(),
  outcome: dispatchActionOutcomeSchema,
  reason: z.string().nullable(),
  by: z.string().nullable(),
  at: z.string(),
});
export type Acted = z.infer<typeof actedSchema>;

// ── `GET /api/dispatch?customerId=` ────────────────────────────────────────

export const shadowComparisonSchema = z.object({
  at: z.string(),
  actual: z.array(z.string()),
  proposed: z.array(
    z.object({
      changeRequestId: z.string(),
      degree: z.number().int().min(1).max(5),
      allowance: z.number().int().min(1).max(4),
      reason: z.string(),
    }),
  ),
  differences: z.array(
    z.object({
      changeRequestId: z.string(),
      actual: z.boolean(),
      proposed: z.boolean(),
      reason: z.string(),
    }),
  ),
});

export const dispatchReportSchema = z.object({
  // What each finding offers, by its key (`next:<id>` for a `next` item — its change request's,
  // or a work item's waiting for intake; the finding's own key otherwise), keep-first
  // (_plans/next-actions.md 6.2, 8.1): its only buttons, built from what it proposes. Every
  // finding offers at least Dismiss. Absent from the core's report before the route attaches them.
  offers: z.record(z.string(), z.array(actionOfferSchema)).optional(),
  shadow: z.array(shadowComparisonSchema).optional(),
  // Each candidate's conflict with the work in flight, worked out in sync.
  scoring: z
    .object({
      candidates: z.array(
        z.object({
          changeRequestId: z.string(),
          degree: z.number().int().min(1).max(5),
          allowance: z.number().int().min(1).max(4),
          reason: z.string(),
        }),
      ),
    })
    .optional(),
  customerId: z.uuid(),
  // The switch (8): the Dispatcher starts a draft whose turn has come by itself.
  acts: z.boolean(),
  evaluatedAt: z.string(),
  next: z.array(nextItemSchema),
  outOfDate: z.array(outOfDateSchema),
  overlaps: z.array(overlapSchema),
  // Findings a person dismissed, hidden until their facts change.
  dismissed: z.number().int().nonnegative(),
  // The last `DISPATCH_ACTED_WINDOW_MS`, newest first.
  acted: z.array(actedSchema),
  judged: z.object({ today: z.number().int().nonnegative(), max: z.number().int().nonnegative() }),
  // Repositories that implement more change requests than `dispatcher.maxImplementing` lets the
  // Dispatcher release — a person's release is not capped (_plans/mvp-rework/10-cr-orchestration.md).
  // Absent from an api before it.
  overImplementingCap: z
    .array(
      z.object({
        repositoryId: z.uuid(),
        repositoryName: z.string(),
        implementing: z.number().int().nonnegative(),
        max: z.number().int().positive(),
      }),
    )
    .optional(),
});
export type DispatchReport = z.infer<typeof dispatchReportSchema>;

export const dispatchQuerySchema = z.object({ customerId: z.uuid() });

// `POST /api/dispatch/dismiss`
export const dismissBodySchema = z.object({
  customerId: z.uuid(),
  findingKey: z.string().min(1).max(300),
});
export type DismissBody = z.infer<typeof dismissBodySchema>;

// `PUT /api/dispatch/settings` (8)
export const dispatchSettingsBodySchema = z.object({ customerId: z.uuid(), acts: z.boolean() });
export type DispatchSettingsBody = z.infer<typeof dispatchSettingsBodySchema>;

// `GET /api/dispatch/change-requests/:id/check?fresh=` (8, R16): one change request's
// out-of-date finding, for the inputs check above a waiting step.
export const inputsCheckQuerySchema = z.object({ fresh: z.stringbool().default(false) });
export const inputsCheckSchema = z.object({
  changeRequestId: z.uuid(),
  // Its customer: what "Continue anyway" dismisses the finding for.
  customerId: z.uuid(),
  // When its repository was last fetched; null: never, in this api's life.
  fetchedAt: z.string().nullable(),
  finding: outOfDateSchema.nullable(),
});
export type InputsCheck = z.infer<typeof inputsCheckSchema>;
