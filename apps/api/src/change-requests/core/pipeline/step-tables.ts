// The default pipeline definitions — `default-cr` and `default-phase` — as
// CODE, and the only place they exist: `CodeWorkflowDefinitionService`
// builds the runtime definition from them, every started CR freezes its own
// copy (`domain/definition-snapshot.ts`), the unit suite pins their shape,
// and the integration fakes are built from them (architecture-review Phases
// 2 and 6). Nothing else may restate a step.
//
// Rows are the snake_case shape each step's zod schema parses (`z.input<…>`
// of `workflow-config-schemas.ts`), so a typo here is a type error and the
// schemas stay the only description of a config.
//
// A design, plan or code review gate's producer and its reviewers per
// assurance level are its LEVEL's (design-levels-adoption 1.1 and 7.1,
// `core/levels/levels.ts`): the row is
// built from the level's declaration when this table is built
// (`gateRowConfigOf`), byte for byte the row it always was plus the level's
// declaration fields, which every row that dispatches a level carries — its doer's
// activity row too (`activityRowConfigOf`, plan-review-on-the-shared-doer-reviewer-base
// 5.2; `test/unit/change-requests/doer-reviewer-step-tables.spec.ts`). A started
// change request runs the rows its frozen definition snapshot holds, so the
// workflow never reads a declaration.
//
// The step indexes are POSITIONAL data: a spec pins the literal table
// (`test/unit/change-requests/cr-step-routing.spec.ts`) so inserting a step is a conscious
// edit and can never silently re-point anything at the wrong index.

import type { z } from 'zod';
import {
  FINAL_REVIEW_MAX_CYCLES,
  REVIEW_MAX_CYCLES,
} from '../../../platform/core/domain/settings/review-and-ship.js';

import {
  activityRowConfigOf,
  gateRowConfigOf,
  levelRowFieldsOf,
} from '../doer-reviewer/gate-rows.js';
import type { GateCycleStepConfig } from '../domain/workflow.js';
import type {
  activityStepConfigSchema,
  childWorkflowStepConfigSchema,
  gateCycleStepConfigSchema,
} from '../domain/workflow-config-schemas.js';
import { declaredLevel, LEVELS } from '../levels/levels.js';

export type StepTableRow =
  | {
      stepIndex: number;
      kind: 'activity';
      activityType: string;
      config?: z.input<typeof activityStepConfigSchema>;
    }
  | {
      stepIndex: number;
      kind: 'gate_cycle';
      activityType?: undefined;
      config: z.input<typeof gateCycleStepConfigSchema>;
    }
  | {
      stepIndex: number;
      kind: 'child_workflow';
      activityType?: undefined;
      config: z.input<typeof childWorkflowStepConfigSchema>;
    };

export type StepTableKind = 'cr' | 'phase';

// The detailed design and its review are not run at a `minimal` triage (step 1's `depth`).
const MINIMAL_SKIPS_DETAIL = { source_step: 1, depths: ['minimal' as const] };

const TEST_DETERMINATION = 'test_determination';
const READS_TEST_DECISION = { step_sources: [TEST_DETERMINATION] };

// A CR's pipeline, from design (_plans/initiatives-and-epics/detailed-design-stage2.md):
// a CR arrives with its intake result, made by change request intake outside
// it, and starts at design triage. The intake step was index 0 until chunk
// 4c took it out of new CRs' tables and 4h out of the code. Every row keeps
// its own literal `stepIndex`, so the table starts at 1 and every index below
// — a gate's `level_source: 1` included — still names the step it always
// named, in every step index a CR has recorded.
export const CR_STEPS: readonly StepTableRow[] = [
  {
    // Triage picks the LEVEL of design. It does not pick whether design
    // happens — a design always happens. There is no skip route, no
    // requester-question park and no human skip-confirm: the verdict's
    // `depth` scales the work below, and that is the whole of it.
    stepIndex: 1,
    kind: 'activity',
    activityType: 'design_triage',
    config: { status_on_entry: 'design' },
  },
  {
    stepIndex: 2,
    kind: 'activity',
    activityType: declaredLevel('architect').doer,
    config: activityRowConfigOf(declaredLevel('architect'), LEVELS, { status_on_entry: 'design' }),
  },
  {
    stepIndex: 3,
    kind: 'gate_cycle',
    // WHO reviews is the assurance level's answer (review-levels Phase 3/5):
    // one reviewer per level, strictly on the architect's obligation list
    // (_plans/obligation-list-review-and-scoped-revision.md, Phase 1) — the
    // architect's level declares them (`activities/solution-design/level.ts`).
    // The level raises the evidence bar, not the head count.
    //
    // L3 is a reviewer of a different model family — a second pass by the
    // same family is worth nothing, and that is what `independence` on the
    // validator call enforces.
    //
    // The concern lenses (security, ops, cost) no longer run here. Rounds
    // that ran them before — a past CR's records, an in-flight CR on its
    // frozen definition — are still read as this gate's
    // (`RETIRED_GATE_VALIDATORS` below).
    config: gateRowConfigOf(declaredLevel('architect'), LEVELS, {
      status_on_entry: 'design_review',
      // The design triage hoists the base level; every gate may only raise it.
      level_source: 1,
      max_cycles: REVIEW_MAX_CYCLES.default,
      cycle_budget: 'review',
      on_block: 'notify_human',
      on_exhausted: 'block',
      label: 'Design review',
      // This gate offers the L1 discount (five-signal-design-triage Phase 3):
      // at assurance level 1 it runs two cycles that pass on exhaustion rather
      // than three that block. It used to be keyed on the triage's `depth`
      // word; it is now keyed on the level, which is the max over what the
      // change MOVES and WHERE it lands — so a one-way door cannot reach it at
      // all, and the explicit "discard the discount" branch is gone with the
      // key that needed it.
      //
      // Two cycles, not one. At one cycle the producer never gets a revise
      // turn, so the reviewer's comments were written for nobody — and since a
      // must-fix vetoes the pass-through (see `hasMustFix`), one cycle would
      // park the change request on a human the first time a reviewer objected.
      // Cycle 2 is that chance.
      discountable: true,
    }),
  },
  {
    // The detailed design (_plans/mvp-rework/07-design-split.md): the approved high-level design,
    // file by file and artifact by artifact. Below the planner, so `plannerOutput` — the highest
    // non-gate result — is still the release planner's.
    //
    // Not run when the triage (step 1) says `minimal` (design-levels-adoption 9.1): the planner
    // builds on the high-level design directly (`MINIMAL_SKIPS_DETAIL`), and so does its review
    // (step 5). A change request frozen before this row keeps running both.
    stepIndex: 4,
    kind: 'activity',
    activityType: declaredLevel('detailed_design').doer,
    config: activityRowConfigOf(declaredLevel('detailed_design'), LEVELS, {
      status_on_entry: 'design',
      skip_at_depth: MINIMAL_SKIPS_DETAIL,
    }),
  },
  {
    // Its own review, one reviewer per level as the high-level design's (gate 3), whose config it
    // copies: the base level is still the triage's (step 1). Its seed boundary is
    // `detailed_design_review` — gate 3 already took `design_review` (`seeds/boundaries.ts`).
    stepIndex: 5,
    kind: 'gate_cycle',
    config: gateRowConfigOf(declaredLevel('detailed_design'), LEVELS, {
      status_on_entry: 'design_review',
      level_source: 1,
      max_cycles: REVIEW_MAX_CYCLES.default,
      cycle_budget: 'review',
      on_block: 'notify_human',
      on_exhausted: 'block',
      label: 'Detailed design review',
      discountable: true,
      skip_at_depth: MINIMAL_SKIPS_DETAIL,
    }),
  },
  {
    stepIndex: 6,
    kind: 'activity',
    activityType: TEST_DETERMINATION,
    config: {
      status_on_entry: 'planning',
      skip_at_depth: MINIMAL_SKIPS_DETAIL,
      upstream_through_level: declaredLevel('detailed_design').id,
      selects_tests: true,
    },
  },
  {
    // The planner (_plans/mvp-rework/08-planner.md) slices: it puts the detailed design's files into
    // phases. Told, never sniffed (req §12): this row tells it a detailed design ran, which holds it
    // to placing every design file and takes its work beyond code from the design. A frozen
    // pre-08 table ran the planning triage here and tells it nothing.
    //
    // At `minimal` no detailed design ran (steps 4–5 are skipped, 9.1), and the row tells it so
    // (design-levels-adoption 9.2): `detailedDesign: 'skipped'` over its own `true`, so it places
    // the high-level design's components instead (`release-plan/design-files.ts`). The literal
    // stays `true`: `false` — nothing told — is what a frozen pre-08 table means.
    stepIndex: 7,
    kind: 'activity',
    activityType: declaredLevel('planner').doer,
    config: {
      ...activityRowConfigOf(declaredLevel('planner'), LEVELS, {
        status_on_entry: 'planning',
        parameters: { detailedDesign: true },
        depth_parameters: { source_step: 1, minimal: { detailedDesign: 'skipped' } },
      }),
      ...READS_TEST_DECISION,
    },
  },
  {
    stepIndex: 8,
    kind: 'gate_cycle',
    config: {
      ...gateRowConfigOf(declaredLevel('planner'), LEVELS, {
        status_on_entry: 'plan_review',
        level_source: 1,
        max_cycles: REVIEW_MAX_CYCLES.default,
        cycle_budget: 'review',
        on_block: 'notify_human',
        on_exhausted: 'block',
        label: 'Plan review',
      }),
      ...READS_TEST_DECISION,
    },
  },
  {
    stepIndex: 9,
    kind: 'child_workflow',
    config: {
      status_on_entry: 'implementation',
      workflow_kind: 'phase',
      iterate_over: 'phases',
    },
  },
  {
    // The merge gate is the repository's checks and nothing else
    // (_plans/designed-tests-decide-merge-gate-runs-check.md, 2.3): `local_verification` runs
    // `check` and the required verification scripts on the whole change, after the target is
    // found to merge (`needsMergeableBase`). A check red on the change goes back to the developer
    // as a fix at CR scope, no phase, inside the accepted plan's work, and the checks run again;
    // failed checks spend their own allowance (`review-and-ship.verification.maxFailures`), and
    // out of it the gate parks for a person. No model reviews the whole change here: the tests a
    // change needs are the test decision's list, held at the developer's last submit, and the
    // before-PR functional area rules are held there too (`scope-completion.ts`).
    // A CR started before this row keeps the gate it froze, the final reviewer included
    // (`cr_reviewer`); its rounds read back through `RETIRED_GATE_VALIDATORS` below.
    //
    // `developer` produces two gates — this one and the phase's code review (PHASE_STEPS
    // step 2). They are told apart by their level: this one is a CR step (`cr/<step id>`), the
    // other a phase step (`phase:<id>/<step id>`); a lookup by producer alone is ambiguous.
    //
    // Built by hand — it is not the developer's level's gate — but its producer is
    // the developer's level's doer, so it carries that level's declaration fields as every row
    // that dispatches a level does (plan-review-on-the-shared-doer-reviewer-base 5.2): its
    // upstream, and the budget continuation of the fix. No `level_id`: it is not the level's gate.
    stepIndex: 10,
    kind: 'gate_cycle',
    config: {
      status_on_entry: 'final_review',
      producer_activity_type: declaredLevel('developer').doer,
      validator_activity_types: ['local_verification'],
      max_cycles: FINAL_REVIEW_MAX_CYCLES.default,
      cycle_budget: 'final_review',
      on_block: 'notify_human',
      on_exhausted: 'block',
      label: 'Final check (merge gate)',
      ...levelRowFieldsOf(declaredLevel('developer'), LEVELS),
      completion_input: {
        level: declaredLevel('developer').id,
        aggregate: true,
        consumers: ['local_verification'],
      },
      ...READS_TEST_DECISION,
    },
  },
  {
    // Runs the repo's configured deploy command and records the preview URL
    // (preview-deploy plan, Phase 1/2). No config → skipped, success — the
    // hermetic e2e (sample-repo) keeps completing.
    stepIndex: 11,
    kind: 'activity',
    activityType: 'preview_deploy',
    config: { status_on_entry: 'final_review' },
  },
  {
    // The running-thing gate, separate from cr_reviewer's diff gate (preview-
    // deploy plan, Phase 2). Seed default `null-reviewer`; the rig pins it to
    // `human` at repository scope. The workflow keeps what it gave
    // (`integrationDecisionOf`, on this step's entry) and tells cr_closer below:
    // only a person's approval or the Null pipeline's `auto_approved` lands; a
    // rejection, a headless approval or no result ends the CR without integrating.
    stepIndex: 12,
    kind: 'activity',
    activityType: 'integration_review',
    config: { status_on_entry: 'final_review' },
  },
  {
    stepIndex: 13,
    kind: 'activity',
    activityType: 'cr_closer',
    config: { status_on_entry: 'final_review' },
  },
];

// Phase steps do NOT carry status_on_entry — they drive PhaseStatus through
// transitionPhaseStateFn, not CrStatus.
export const PHASE_STEPS: readonly StepTableRow[] = [
  { stepIndex: 0, kind: 'activity', activityType: 'phase_planner' },
  {
    stepIndex: 1,
    kind: 'activity',
    activityType: declaredLevel('developer').doer,
    config: {
      ...activityRowConfigOf(declaredLevel('developer'), LEVELS, {
        completion_input: { level: declaredLevel('developer').id, aggregate: false },
      }),
      ...READS_TEST_DECISION,
    },
  },
  {
    // The phase's code review: the developer's level (design-levels-adoption 7.1,
    // `activities/developer/level.ts`) names the producer and the code reviewer per level; the
    // table places `local_verification` beside each.
    stepIndex: 2,
    kind: 'gate_cycle',
    config: {
      ...gateRowConfigOf(
        declaredLevel('developer'),
        LEVELS,
        {
          // local_verification runs as a validator (Phase 8, P8-D4): a failed
          // check returns decision:'rejected' + the failing output as comments,
          // which the gate threads back to the developer for a revise turn,
          // bounded by max_cycles. No standalone verification step / on_failed.
          // No `level_source`: a phase gate cannot name a step index in the CR
          // workflow. Its base is the level the CR resolved before entering the
          // phase, handed in as `inheritedAssurance`, raised by anything the
          // phase's own steps hoisted (the developer's `touchedAreas`).
          // `local_verification` rides at every level: the suite runs whichever
          // reviewer reads the diff, so L2's added lever is narrower and cheaper
          // than "run the tests" — it is that the reviewer must establish its own
          // finding rather than assert it.
          max_cycles: REVIEW_MAX_CYCLES.default,
          cycle_budget: 'review',
          on_block: 'notify_human',
          on_exhausted: 'block',
          label: 'Code review',
        },
        ['local_verification'],
      ),
      ...READS_TEST_DECISION,
    },
  },
  { stepIndex: 3, kind: 'activity', activityType: 'remote_ci' },
  {
    stepIndex: 4,
    kind: 'activity',
    activityType: 'phase_committer',
    config: {
      completion_input: { level: declaredLevel('developer').id, aggregate: false },
      completion_policy: declaredLevel('developer').completion,
    },
  },
  {
    stepIndex: 5,
    kind: 'activity',
    activityType: 'phase_closer',
    config: {
      completion_input: { level: declaredLevel('developer').id, aggregate: false },
      completion_policy: declaredLevel('developer').completion,
    },
  },
];

// Validators a gate of these tables ran once and no longer runs, by the level
// they ran at, keyed by the gate: its producer, and whether it is the gate of the
// whole change (`completion_input.aggregate`, the merge gate). `developer`
// produces two gates — the phase's code review and the merge gate, CR step 9 —
// so the producer alone does not name one. Not a step: the workflow never reads
// it — a CR runs the validators its frozen definition names
// (`domain/definition-snapshot.ts`).
// What reads it is every reader of the CURRENT tables that places a past or
// in-flight run in its gate — position and history (`gate-history/gate.ts`
// `validatorsOf`), the roster's gate lookup (`review-protocol/roster.ts`) and
// the gate ledger's outcomes — so a retired reviewer's records keep their gate
// and their place in its trail. Listed per level so a gate's validators read
// in the order they always ran.
//
// The design gate's concern lenses ran at L2 and L3 beside the level's reviewer
// until one reviewer per level replaced them
// (_plans/obligation-list-review-and-scoped-revision.md, 1.4).
const RETIRED_DESIGN_LENSES: readonly string[] = [
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
];

// The final review ran after the checks at the merge gate, at every level, until the gate
// became the checks alone (_plans/designed-tests-decide-merge-gate-runs-check.md, 2.3).
const RETIRED_FINAL_REVIEW: readonly string[] = ['cr_reviewer'];

export interface RetiredGateValidators {
  readonly producer: string;
  readonly wholeChange: boolean;
  readonly byLevel: Readonly<Record<1 | 2 | 3, readonly string[]>>;
}

export const RETIRED_GATE_VALIDATORS: readonly RetiredGateValidators[] = [
  {
    producer: 'solution_architect',
    wholeChange: false,
    byLevel: { 1: [], 2: RETIRED_DESIGN_LENSES, 3: RETIRED_DESIGN_LENSES },
  },
  {
    producer: 'developer',
    wholeChange: true,
    byLevel: { 1: RETIRED_FINAL_REVIEW, 2: RETIRED_FINAL_REVIEW, 3: RETIRED_FINAL_REVIEW },
  },
];

/** A gate as the retired validators are keyed by: read off its row's config. */
export type RetiredGateKey = Pick<GateCycleStepConfig, 'producerActivityType' | 'completionInput'>;

// The validators `gate` once ran at `level` and no longer does; empty for a gate with none.
export function retiredGateValidators(gate: RetiredGateKey, level: 1 | 2 | 3): readonly string[] {
  const wholeChange = gate.completionInput?.aggregate === true;
  const retired = RETIRED_GATE_VALIDATORS.find(
    (entry) => entry.producer === gate.producerActivityType && entry.wholeChange === wholeChange,
  );
  if (retired === undefined) return [];
  if (level === 1) return retired.byLevel[1];
  return level === 2 ? retired.byLevel[2] : retired.byLevel[3];
}

export const STEP_TABLES: Readonly<Record<StepTableKind, readonly StepTableRow[]>> = {
  cr: CR_STEPS,
  phase: PHASE_STEPS,
};

// The definition ids (`CodeWorkflowDefinitionService` derives step ids from them).
export const DEFAULT_DEFINITION_NAMES: Readonly<Record<StepTableKind, string>> = {
  cr: 'default-cr',
  phase: 'default-phase',
};
