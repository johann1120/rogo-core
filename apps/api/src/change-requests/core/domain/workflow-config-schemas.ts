import { doerFlowNames, type FlowSelection } from '../doer-flows/shared/flow.js';
// Zod schemas for the per-step `config` JSON. Used only by the loader
// activity (P5-D18) — workflow files never import zod, so determinism stays
// intact. snake_case (DB shape) is converted to camelCase via `.transform`.
//
// The schemas are deliberately NOT annotated `z.ZodType<Out>`: that erases the
// input type, and `core/pipeline/step-tables.ts` types the code-owned step
// tables as `z.input<typeof …Schema>` — the snake_case shape these parse — so
// there is exactly one description of a step config and no hand-written
// mirror of it. The `.transform((raw): Out => …)` return annotation is what
// still pins each output to its domain interface.

import {
  completionDeclarationSchema,
  crGateValidatorRoleSchema,
  crStatusSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';
import { REVIEW_MAX_CYCLES } from '../../../platform/core/domain/settings/review-and-ship.js';

import type {
  ActivityStepConfig,
  ChildWorkflowStepConfig,
  GateCycleDepthOverrides,
  GateCycleStepConfig,
  GateCycleValidatorsByLevel,
  LevelRowDeclaration,
  StepDepthParameters,
  StepDepthSkip,
} from './workflow.js';

const stepDepthSchema = z.enum(['minimal', 'full']);

// A step not run at these triage depths (design-levels-adoption 9.1): the step whose output hoists
// `depth` (the design triage) and the depths. Same shape as `depth_overrides.source_step`.
const skipAtDepthSchema = z.object({
  source_step: z.number().int().min(0),
  depths: z.array(stepDepthSchema).min(1),
});

// Parameters told at one triage depth, over the step's own (design-levels-adoption 9.2).
const depthParametersSchema = z.object({
  source_step: z.number().int().min(0),
  minimal: z.record(z.string(), z.unknown()).optional(),
  full: z.record(z.string(), z.unknown()).optional(),
});

function mapSkipAtDepth(raw: z.infer<typeof skipAtDepthSchema>): StepDepthSkip {
  return { sourceStep: raw.source_step, depths: [...raw.depths] };
}

function mapDepthParameters(raw: z.infer<typeof depthParametersSchema>): StepDepthParameters {
  const out: StepDepthParameters = { sourceStep: raw.source_step };
  if (raw.minimal !== undefined) out.minimal = raw.minimal;
  if (raw.full !== undefined) out.full = raw.full;
  return out;
}

// What every row that dispatches a doer/reviewer level carries of its declaration
// (plan-review-on-the-shared-doer-reviewer-base 5.2, `doer-reviewer/gate-rows.ts`
// `levelRowFieldsOf`): the doers of its upstream levels, root first, whether its gate routes a
// design correction, and whether its doer's run continues over a budget ceiling. Absent on every
// row frozen before them: such a row is read through `pipeline/legacy-row-declarations.ts`.
export const completionInputSchema = z.strictObject({
  level: z.string().min(1),
  aggregate: z.boolean(),
  consumers: z.array(z.string().min(1)).optional(),
});

const levelRowFields = {
  completion_input: completionInputSchema.optional(),
  completion_policy: completionDeclarationSchema.optional(),
  upstream_producers: z.array(z.string().min(1)).optional(),
  routes_design_corrections: z.boolean().optional(),
  continues_across_budget: z.boolean().optional(),
  step_sources: z.array(z.string().min(1)).optional(),
  upstream_through_level: z.string().min(1).optional(),
};

// A row's declaration fields, camelCased; none on a row frozen before them.
function levelRowFieldsOf(raw: {
  completion_input?: import('./completion-input.js').CompletionInput | undefined;
  completion_policy?:
    | import('../doer-reviewer/completion-sources.js').CompletionDeclaration
    | undefined;
  upstream_producers?: string[] | undefined;
  routes_design_corrections?: boolean | undefined;
  continues_across_budget?: boolean | undefined;
  step_sources?: string[] | undefined;
  upstream_through_level?: string | undefined;
}): LevelRowDeclaration {
  return {
    ...(raw.completion_input !== undefined && { completionInput: raw.completion_input }),
    ...(raw.completion_policy !== undefined && { completionPolicy: raw.completion_policy }),
    ...(raw.upstream_producers !== undefined && {
      upstreamProducers: [...raw.upstream_producers],
    }),
    ...(raw.routes_design_corrections !== undefined && {
      routesDesignCorrections: raw.routes_design_corrections,
    }),
    ...(raw.continues_across_budget !== undefined && {
      continuesAcrossBudget: raw.continues_across_budget,
    }),
    ...(raw.step_sources !== undefined && { stepSources: [...raw.step_sources] }),
    ...(raw.upstream_through_level !== undefined && {
      upstreamThroughLevel: raw.upstream_through_level,
    }),
  };
}

export const activityStepConfigSchema = z
  .object({
    status_on_entry: crStatusSchema.optional(),
    parameters: z.record(z.string(), z.unknown()).optional(),
    skip_at_depth: skipAtDepthSchema.optional(),
    depth_parameters: depthParametersSchema.optional(),
    selects_tests: z.boolean().optional(),
    ...levelRowFields,
  })
  .transform((raw): ActivityStepConfig => {
    const out: ActivityStepConfig = {};
    if (raw.status_on_entry !== undefined) out.statusOnEntry = raw.status_on_entry;
    if (raw.parameters !== undefined) out.parameters = raw.parameters;
    if (raw.skip_at_depth !== undefined) out.skipAtDepth = mapSkipAtDepth(raw.skip_at_depth);
    if (raw.depth_parameters !== undefined)
      out.depthParameters = mapDepthParameters(raw.depth_parameters);
    if (raw.selects_tests !== undefined) out.selectsTests = raw.selects_tests;
    Object.assign(out, levelRowFieldsOf(raw));
    return out;
  });

const depthOverrideSchema = z.object({
  max_cycles: z.number().int().min(1).max(20).optional(),
  on_exhausted: z.enum(['pass', 'block']).optional(),
});

const validatorListSchema = z.array(z.string().min(1)).min(1);

// Spelled out per level rather than a keyed record, for the same reason
// `depth_overrides` spells out its two depths: a record over a numeric enum
// demands every key be handled at the index site, and a payload-derived key
// has no business in an index expression.
const validatorsByLevelSchema = z.object({
  '1': validatorListSchema,
  '2': validatorListSchema,
  '3': validatorListSchema,
});

function flowField(
  flow: { name: FlowSelection['name']; evidence?: boolean | undefined } | undefined,
): Pick<GateCycleStepConfig, 'doerFlow'> {
  if (flow === undefined) return {};
  return {
    doerFlow: { name: flow.name, ...(flow.evidence !== undefined && { evidence: flow.evidence }) },
  };
}

export const gateCycleStepConfigSchema = z
  .object({
    status_on_entry: crStatusSchema.optional(),
    producer_activity_type: z.string().min(1),
    doer_flow: z
      .object({ name: z.enum(doerFlowNames), evidence: z.boolean().optional() })
      .strict()
      .optional(),
    retry_producer: z.boolean().optional(),
    // Optional ONLY when `validators_by_level` is given, in which case it is
    // derived as the union — one source of truth, and `collectActivityTypes`
    // keeps seeing every validator the gate can reach.
    validator_activity_types: validatorListSchema.optional(),
    validator_roles: z.record(z.string().min(1), crGateValidatorRoleSchema).optional(),
    validators_by_level: validatorsByLevelSchema.optional(),
    // The doer/reviewer level this gate reviews, and the levels it builds on — its declared
    // `parent` (null: the top level) and the one it builds on when that parent's row was skipped
    // at the triage's depth (plan-review-on-the-shared-doer-reviewer-base 3.1). Written by
    // `gateRowConfigOf` from the level's declaration; absent on every row frozen before, which
    // keeps such a change request on the legacy upstream path.
    level_id: z.string().min(1).optional(),
    level_parent: z.string().min(1).nullable().optional(),
    level_parent_when_skipped: z.string().min(1).optional(),
    // The level's declaration fields every row that dispatches it carries (5.2): on a gate row,
    // its producer's level's.
    ...levelRowFields,
    // Which step result carries the base assurance level (review-levels
    // Phase 3). Same shape as `depth_overrides.source_step`.
    level_source: z.number().int().min(0).optional(),
    max_cycles: z.number().int().min(1).max(20).default(REVIEW_MAX_CYCLES.default),
    cycle_budget: z.enum(['review', 'final_review']).optional(),
    l1_max_cycles: z.number().int().min(1).max(20).optional(),
    max_check_failures: z.number().int().min(1).max(20).optional(),
    approval_policy: z.enum(['all', 'majority']).default('all'),
    on_block: z.enum(['notify_human', 'fail']).default('notify_human'),
    // Explicit on every gate (Phase 10): no default, so a table row has to
    // say whether running out of cycles blocks or passes.
    on_exhausted: z.enum(['pass', 'block']),
    label: z.string().min(1).optional(),
    // five-signal-design-triage Phase 3 — this gate offers the L1 discount.
    discountable: z.boolean().optional(),
    // SUPERSEDED by `discountable`; parsed so a definition snapshot frozen
    // before Phase 3 still resolves the budget it was frozen with.
    depth_overrides: z
      .object({
        source_step: z.number().int().min(0),
        // Spelled out rather than a keyed record: `z.record` over an enum
        // demands every key, and an override for one depth only is the
        // normal case.
        overrides: z.object({
          minimal: depthOverrideSchema.optional(),
          full: depthOverrideSchema.optional(),
        }),
      })
      .optional(),
    skip_at_depth: skipAtDepthSchema.optional(),
  })
  .refine(
    (raw) => raw.validator_activity_types !== undefined || raw.validators_by_level !== undefined,
    {
      message: 'a gate declares validator_activity_types, validators_by_level, or both',
    },
  )
  .transform((raw): GateCycleStepConfig => {
    const byLevel =
      raw.validators_by_level === undefined
        ? undefined
        : mapValidatorsByLevel(raw.validators_by_level);
    const declared = raw.validator_activity_types ?? unionOfLevels(byLevel);
    const [first, ...rest] = declared;
    if (first === undefined) {
      // The .min(1) refinements already enforce this; the destructure is for
      // the tuple type below.
      throw new Error('validator_activity_types is empty');
    }
    const validators: [string, ...string[]] = [first, ...rest];
    const out: GateCycleStepConfig = {
      producerActivityType: raw.producer_activity_type,
      ...flowField(raw.doer_flow),
      validatorActivityTypes: validators,
      maxCycles: raw.max_cycles,
      approvalPolicy: raw.approval_policy,
      onBlock: raw.on_block,
      onExhausted: raw.on_exhausted,
    };
    if (raw.cycle_budget !== undefined) out.cycleBudget = raw.cycle_budget;
    if (raw.validator_roles !== undefined) out.validatorRoles = raw.validator_roles;
    if (raw.retry_producer !== undefined) out.retryProducer = raw.retry_producer;
    if (raw.l1_max_cycles !== undefined) out.l1MaxCycles = raw.l1_max_cycles;
    if (raw.max_check_failures !== undefined) out.maxCheckFailures = raw.max_check_failures;
    if (raw.status_on_entry !== undefined) out.statusOnEntry = raw.status_on_entry;
    if (raw.label !== undefined) out.label = raw.label;
    if (raw.discountable !== undefined) out.discountable = raw.discountable;
    if (raw.depth_overrides !== undefined)
      out.depthOverrides = mapDepthOverrides(raw.depth_overrides);
    if (byLevel !== undefined) out.validatorsByLevel = byLevel;
    Object.assign(out, levelFieldsOf(raw), levelRowFieldsOf(raw));
    if (raw.level_source !== undefined) out.levelSource = raw.level_source;
    if (raw.skip_at_depth !== undefined) out.skipAtDepth = mapSkipAtDepth(raw.skip_at_depth);
    return out;
  });

// A level gate row's declaration fields, camelCased; none on a row frozen before them.
function levelFieldsOf(raw: {
  level_id?: string | undefined;
  level_parent?: string | null | undefined;
  level_parent_when_skipped?: string | undefined;
}): Pick<GateCycleStepConfig, 'levelId' | 'levelParent' | 'levelParentWhenSkipped'> {
  return {
    ...(raw.level_id !== undefined && { levelId: raw.level_id }),
    ...(raw.level_parent !== undefined && { levelParent: raw.level_parent }),
    ...(raw.level_parent_when_skipped !== undefined && {
      levelParentWhenSkipped: raw.level_parent_when_skipped,
    }),
  };
}

function mapValidatorsByLevel(raw: {
  '1': string[];
  '2': string[];
  '3': string[];
}): GateCycleValidatorsByLevel {
  return { 1: asTuple(raw['1']), 2: asTuple(raw['2']), 3: asTuple(raw['3']) };
}

function asTuple(list: string[]): [string, ...string[]] {
  const [first, ...rest] = list;
  if (first === undefined) throw new Error('a level names no validators');
  return [first, ...rest];
}

// Every validator any level can run, deduped and sorted so the derived list
// is stable — it rides in a frozen definition snapshot.
function unionOfLevels(byLevel: GateCycleValidatorsByLevel | undefined): string[] {
  if (byLevel === undefined) return [];
  return [...new Set([...byLevel[1], ...byLevel[2], ...byLevel[3]])].toSorted((a, b) =>
    a.localeCompare(b),
  );
}

interface RawDepthOverride {
  max_cycles?: number | undefined;
  on_exhausted?: 'pass' | 'block' | undefined;
}

// The two depths are spelled out rather than iterated: naming them keeps a
// payload-derived key out of an index expression.
function mapDepthOverrides(raw: {
  source_step: number;
  overrides: { minimal?: RawDepthOverride | undefined; full?: RawDepthOverride | undefined };
}): GateCycleDepthOverrides {
  const overrides: GateCycleDepthOverrides['overrides'] = {};
  const minimal = mapOne(raw.overrides.minimal);
  const full = mapOne(raw.overrides.full);
  if (minimal !== undefined) overrides.minimal = minimal;
  if (full !== undefined) overrides.full = full;
  return { sourceStep: raw.source_step, overrides };
}

function mapOne(
  raw: RawDepthOverride | undefined,
): { maxCycles?: number; onExhausted?: 'pass' | 'block' } | undefined {
  if (raw === undefined) return undefined;
  const out: { maxCycles?: number; onExhausted?: 'pass' | 'block' } = {};
  if (raw.max_cycles !== undefined) out.maxCycles = raw.max_cycles;
  if (raw.on_exhausted !== undefined) out.onExhausted = raw.on_exhausted;
  return out;
}

export const childWorkflowStepConfigSchema = z
  .object({
    status_on_entry: crStatusSchema.optional(),
    // 'phase' iterates synthesized phases. 'request_intake' is read only from
    // the frozen definition of a CR made before stage 2's 4c; no table has it
    // and the workflow no longer runs it (4h).
    workflow_kind: z.enum(['phase', 'request_intake']),
    iterate_over: z.literal('phases').optional(),
  })
  .transform((raw): ChildWorkflowStepConfig => {
    const out: ChildWorkflowStepConfig = {
      workflowKind: raw.workflow_kind,
    };
    if (raw.iterate_over !== undefined) out.iterateOver = raw.iterate_over;
    if (raw.status_on_entry !== undefined) out.statusOnEntry = raw.status_on_entry;
    return out;
  });
