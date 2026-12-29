import { z } from 'zod';

import { areaAlignmentFields, productAreaOptionsSchema } from './areas.js';

// Native plan format 2: product areas are definitions and each standalone work item names its
// complete product area set. Repository functional areas remain a separate code-map vocabulary.
// Older stored grids are retained as versioned raw history, never parsed through this schema.

// ── refs ──────────────────────────────────────────────────────────────────────

export const PLAN_PHASE_REF = /^P[1-9]\d{0,2}$/;
export const PLAN_AREA_REF = /^A[1-9]\d{0,2}$/;
export const PLAN_ITEM_REF = /^W[1-9]\d{0,2}$/;
export const PLAN_CRITERION_ID = /^AC[1-9]\d{0,2}$/;

const phaseRef = z.string().regex(PLAN_PHASE_REF);
const areaRef = z.string().regex(PLAN_AREA_REF);
const itemRef = z.string().regex(PLAN_ITEM_REF);
const criterionId = z.string().regex(PLAN_CRITERION_ID);

// ── the work item vocabulary ──────────────────────────────────────────────────

// The kinds a plan files: one change request, one pull request each. An Epic is not filed — a plan
// splits work by creating more work items (the plan's decision "No Epics").
export const PLAN_ITEM_KINDS = ['request', 'bug', 'tech_debt'] as const;
export type PlanItemKind = (typeof PLAN_ITEM_KINDS)[number];

// The headings a work item's description may sit under: any kind's own word for it.
export const PLAN_DESCRIPTION_HEADINGS = [
  "What's needed",
  'What happened',
  'What it is',
  'Description',
] as const;

export const PLAN_DONE_WHEN_HEADING = 'Done when';

// A kind's own text, by the heading the work item form gives it, to the input's key.
export const PLAN_ITEM_TEXT: Readonly<Record<PlanItemKind, Readonly<Record<string, string>>>> = {
  request: { 'Why it matters': 'why' },
  bug: {
    'What should happen': 'expected',
    'Steps to reproduce': 'steps',
    Evidence: 'evidence',
    'Proposed fix': 'proposedFix',
  },
  tech_debt: { 'What it costs': 'cost', 'Proposed fix': 'proposedFix' },
};

// A kind's one-line fields, by their label (`Severity: high`), to the input's key.
export const PLAN_ITEM_LINES: Readonly<Record<PlanItemKind, Readonly<Record<string, string>>>> = {
  request: { Type: 'requestType' },
  bug: { Severity: 'severity', Environment: 'environment' },
  tech_debt: { Category: 'category', 'Found in': 'foundIn' },
};

// The one-line fields whose value is one of a closed set (`Severity: High` reads `high`); the
// others keep what is written.
export const PLAN_SETTLED_FIELDS: ReadonlySet<string> = new Set([
  'requestType',
  'severity',
  'category',
]);

// The field that is a kind's first "Done when" line (`DW1`), ahead of its listed ones: a Bug's What
// should happen. A phase's `AC<n>` is numbered after it.
export const PLAN_FIRST_DONE_WHEN: Readonly<Partial<Record<PlanItemKind, string>>> = {
  bug: 'expected',
};

// ── the parsed grid ───────────────────────────────────────────────────────────

export const planGridHeaderSchema = z.object({
  repository: z.string(),
  product: z.string(),
  project: z.string(),
  env: z.string(),
});
export type PlanGridHeader = z.infer<typeof planGridHeaderSchema>;

export const planAreaReferenceSchema = z.union([areaRef, z.uuid()]);
export const planAreaSchema = z.object({
  ref: areaRef,
  title: z.string().trim().min(1).max(255),
  areaId: z.uuid().nullable(),
  parentRef: planAreaReferenceSchema.nullable(),
  description: z.string().nullable(),
  ...areaAlignmentFields,
});
export type PlanArea = z.infer<typeof planAreaSchema>;

// What a dependency names: another work item of the grid, or an open work item of the customer by
// its number (`RQ-12`, `#12`) or id.
export const planDependencyTargetSchema = z.union([
  z.object({ ref: itemRef }),
  z.object({ workItem: z.string().min(1) }),
]);
export type PlanDependencyTarget = z.infer<typeof planDependencyTargetSchema>;

export const planDependencySchema = z.object({
  on: planDependencyTargetSchema,
  why: z.string(),
  // The phase whose row names it.
  phaseId: phaseRef,
});
export type PlanDependency = z.infer<typeof planDependencySchema>;

export const planCriterionSchema = z.object({ id: criterionId, text: z.string() });

export const planWorkItemSchema = z.object({
  ref: itemRef,
  existing: z.string().min(1).nullable().default(null),
  // Complete product-area link set; empty files as Uncategorized.
  productAreaRefs: z.array(planAreaReferenceSchema),
  kind: z.string(),
  title: z.string(),
  description: z.string(),
  acceptanceCriteria: z.array(planCriterionSchema),
  // Its phases' steps, composed in phase order: what design reads as the proposed approach.
  guidance: z.string(),
  // Functional area ids of the repository's code map, in order; the first is the primary.
  functionalAreas: z.array(z.string()),
  // Those of them the plan marks ★ new — not in the code map yet; this plan's work adds them.
  // Defaulted: a check stored before the mark existed reads with none.
  newFunctionalAreas: z.array(z.string()).default([]),
  // The kind's own fields by the input's key (`why`, `severity`, `expected`, …).
  fields: z.record(z.string(), z.string()),
  attachmentIds: z.array(z.uuid()).default([]),
  // In the grid's order.
  phaseIds: z.array(phaseRef),
  dependsOn: z.array(planDependencySchema),
});
export type PlanWorkItem = z.infer<typeof planWorkItemSchema>;

export const planPhaseSchema = z.object({
  id: phaseRef,
  title: z.string(),
  // The first paragraph of its section.
  summary: z.string(),
  // Its section's text after `Covers:`: its steps.
  body: z.string(),
  // The "Done when" lines of its work item it delivers.
  criteria: z.array(criterionId),
  // Its primary functional area, from the grid.
  area: z.string().nullable(),
  // The work item this phase delivers.
  workItemRef: itemRef,
});
export type PlanPhase = z.infer<typeof planPhaseSchema>;

export const planOverrideTargetSchema = z.object({
  kind: z.enum(['phase', 'area', 'work_item']),
  ref: z.string(),
});

// A person's written overrule of one fit judge finding, kept on what it concerns when filed.
export const planOverrideSchema = z.object({
  on: planOverrideTargetSchema,
  finding: z.string(),
  reason: z.string(),
});
export type PlanOverride = z.infer<typeof planOverrideSchema>;

export const planGridSchema = z.object({
  formatVersion: z.literal(2),
  header: planGridHeaderSchema.nullable(),
  plan: z.object({ title: z.string() }),
  areas: z.array(planAreaSchema),
  workItems: z.array(planWorkItemSchema),
  // One per grid row, in the grid's order.
  phases: z.array(planPhaseSchema),
  overrides: z.array(planOverrideSchema),
});
export type PlanGrid = z.infer<typeof planGridSchema>;

// ── problems ──────────────────────────────────────────────────────────────────

export const PLAN_PROBLEM_CODES = [
  // reading the plan
  'no_header',
  'no_grid',
  'grid_columns',
  'grid_row',
  'unsupported_format',
  'area_section',
  'item_section',
  'phase_section',
  'unknown_heading',
  'criterion_line',
  'misplaced',
  'missing_section',
  'not_in_grid',
  // the cut (2.2)
  'phase_in_two_items',
  'phases_not_consecutive',
  'unknown_area',
  'new_area_exists',
  'unknown_product_area',
  'invalid_area_parent',
  'area_parent_cycle',
  'area_alignment',
  'no_done_when',
  'no_guidance',
  'kind_not_filed',
  'invalid_field',
  'existing_item',
  'updates_existing',
  'unknown_criterion',
  // size (2.3)
  'phase_too_small',
  // a new functional area, acknowledged
  'new_area',
  // dependencies (2.4)
  'dependency_cycle',
  'unknown_dependency',
  'dependency_without_why',
  'dependency_on_later_item',
  // overrides and the fit judge (Phase 3)
  'override_unknown',
  'fit_duplicate_of',
  'fit_split',
  'fit_merge_with',
] as const;
export const planProblemCodeSchema = z.enum(PLAN_PROBLEM_CODES);
export type PlanProblemCode = z.infer<typeof planProblemCodeSchema>;

export const planProblemSchema = z.object({
  code: planProblemCodeSchema,
  message: z.string(),
  // The ref it is about (`P3`, `W2`, `F1`), or the plan's line (`line 42`).
  at: z.string().optional(),
  // Set when a person's override in the grid clears it.
  overriddenBy: z.string().optional(),
});
export type PlanProblem = z.infer<typeof planProblemSchema>;

// ── cohesion and deliverability ───────────────────────────────────────────────

// No per-phase ownership verdict: one work item may span several product or functional areas.
export const planFitAnswerSchema = z.object({
  newAreas: z.array(
    z.object({
      area: areaRef,
      verdict: z.enum(['justified', 'duplicate_of']),
      of: z.uuid().optional(),
      reason: z.string().min(1).max(400),
    }),
  ),
  workItems: z.array(
    z.object({
      workItem: itemRef,
      verdict: z.enum(['right_size', 'split', 'merge_with']),
      atPhase: phaseRef.optional(),
      needsMoreThanOnePr: z.boolean().optional(),
      with: itemRef.optional(),
      reason: z.string().min(1).max(400),
    }),
  ),
});
export type PlanFitAnswer = z.infer<typeof planFitAnswerSchema>;

// What the judge said, or why it could not: `not_checked` is never a pass.
export const planFitResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('checked'), answer: planFitAnswerSchema }),
  z.object({ status: z.literal('not_checked'), cause: z.string() }),
]);
export type PlanFitResult = z.infer<typeof planFitResultSchema>;

// ── the plan tools (Phase 4 and 5) ────────────────────────────────────────────

const openWorkItemSchema = z.object({
  id: z.uuid(),
  displayNumber: z.string(),
  title: z.string(),
  kind: z.string(),
  status: z.string(),
});

// Every taxonomy/synchronization fact a check depends on is captured in this context and digest.
export const planSynchronizationSchema = z.object({
  enforcedDepth: z.number().int().nonnegative(),
  repositoryIds: z.array(z.uuid()),
  mappings: productAreaOptionsSchema.shape.mappings,
  repositoryMaps: z.array(
    z.object({
      repositoryId: z.uuid(),
      name: z.string(),
      map: productAreaOptionsSchema.shape.repositories.element.shape.map,
    }),
  ),
});
export const planContextSchema = z.object({
  formatVersion: z.literal(2),
  customerId: z.uuid(),
  clientId: z.uuid(),
  repository: z.object({ id: z.uuid(), name: z.string() }),
  product: z.object({ id: z.uuid(), name: z.string() }),
  project: z.object({ id: z.uuid(), name: z.string() }),
  productAreas: z.array(
    z.object({
      id: z.uuid(),
      title: z.string(),
      parentId: z.uuid().nullable(),
      path: z.array(z.string()),
      description: z.string().nullable(),
      openWorkItems: z.array(openWorkItemSchema),
    }),
  ),
  productWorkItems: z.array(openWorkItemSchema.extend({ areaIds: z.array(z.uuid()) })),
  functionalAreas: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      purpose: z.string(),
      parent: z.string().nullable(),
    }),
  ),
  codeMap: z.object({
    status: z.enum(['ok', 'none', 'unreadable', 'invalid']),
    headSha: z.string().nullable(),
    messages: z.array(z.string()),
  }),
  synchronization: planSynchronizationSchema,
  digest: z.string(),
});
export type PlanContext = z.infer<typeof planContextSchema>;

// A check of one plan text against one context (`plan_grid_check`). `checkId` names the kept
// result `plan_file` files; null when nothing was kept — the rules found errors before the judge,
// or the judge could not answer (`fit.status: not_checked`, asked again on the next call).
export const planCheckResultSchema = z.object({
  formatVersion: z.literal(2),
  checkId: z.uuid().nullable(),
  digest: z.string(),
  contextDigest: z.string(),
  errors: z.array(planProblemSchema),
  warnings: z.array(planProblemSchema),
  fit: planFitResultSchema,
});
export type PlanCheckResult = z.infer<typeof planCheckResultSchema>;

const customerArg = { customerId: z.uuid() };

export const PLAN_READ_INPUTS = {
  plan_context: z.object({ ...customerArg, repositoryId: z.uuid() }),
  plan_grid_check: z.object({
    ...customerArg,
    repositoryId: z.uuid(),
    // Where the plan file lives in the repository (`_plans/<name>.md`): part of its identity.
    planPath: z.string().trim().min(1).max(500),
    planText: z.string().min(1).max(400_000),
  }),
};

// `plan_file`: the check's id is the whole input — the payload filed is the one that check stored.
export const PLAN_ACT_INPUTS = {
  plan_file: z.object({ ...customerArg, checkId: z.uuid() }),
};
