// The final review names no level's activity type (plan-review-on-the-shared-doer-reviewer-base
// 5.5, 6.3): its `prior_output` directives name the sides of the final gate (`of: 'upstream'` — the
// doers the developer's level builds on — and `of: 'reviewed'`, the gate's producer, per phase and
// at change-request scope), resolved off the run's frozen row, and its fixer and prompt views come
// from the developer's level declaration. They must resolve to exactly the directives it named
// before — on the tables that ran it, on a definition frozen before the rows carried their level's fields,
// and on one frozen with the final review as its own inert producer — so every phase's
// `developer@phase-<n>` record and the fix's `developer@cr` check are read as they were, and the
// aggregate adapter (5.5) reads the same keys.

import { describe, expect, it } from 'vitest';
import { activityPriorOutputPrompt } from '../../../src/change-requests/core/activities/activity-types.js';
import { crReviewer } from '../../../src/change-requests/core/activities/cr-reviewer/definition.js';
import { functionalAreaReasons } from '../../../src/change-requests/core/activities/cr-reviewer/gate.js';
import { developerLevel } from '../../../src/change-requests/core/activities/developer/level.js';
import type { DefinitionSnapshot } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import type {
  NamedPriorOutputDirective,
  PriorOutputDirective,
} from '../../../src/change-requests/core/domain/prior-output.js';
import type { GateCycleStepConfig } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { reviewedSidesOfGate } from '../../../src/change-requests/core/pipeline/legacy-row-declarations.js';
import { priorOutputDirectivesAt } from '../../../src/change-requests/core/review-protocol/roster.js';
import { finalReviewCrDefinition } from '../../_helpers/final-review-gate.js';

// What the final review's definition named before it read the gate's sides (its `prior_output`
// directives, in their order).
const NAMED_BEFORE: (NamedPriorOutputDirective & { kind: 'prior_output' })[] = [
  { kind: 'prior_output', activity_type: 'phase_committer', required: false },
  {
    kind: 'prior_output',
    activity_type: 'developer',
    required: false,
    cr_level: true,
    fields: ['functionalAreaCheck'],
  },
  { kind: 'prior_output', activity_type: 'request_intake', required: false },
  { kind: 'prior_output', activity_type: 'design_triage', required: false },
  { kind: 'prior_output', activity_type: 'solution_architect', required: false },
  { kind: 'prior_output', activity_type: 'detailed_design', required: false },
  { kind: 'prior_output', activity_type: 'release_planner', required: false },
  { kind: 'prior_output', activity_type: 'developer', required: false, per_phase: true },
];

const ANSWERS_ONLY = { payload: [], hoisted: ['documentConformance'] };

// The definition a change request froze while its merge gate still ran the final review.
function withFinalReviewGate(): DefinitionSnapshot {
  return { cr: finalReviewCrDefinition(), phase: buildDefaultDefinition('phase') };
}

// That definition with its final gate's row config replaced.
function withFinalRow(
  change: (config: GateCycleStepConfig) => GateCycleStepConfig,
): DefinitionSnapshot {
  const definition = withFinalReviewGate();
  return {
    ...definition,
    cr: {
      ...definition.cr,
      steps: definition.cr.steps.map((row) =>
        row.kind === 'gate_cycle' && row.config.validatorActivityTypes.includes('cr_reviewer')
          ? { ...row, config: change(row.config) }
          : row,
      ),
    },
  };
}

// The final row as a CR started before the rows carried their level's fields froze it.
const LEVEL_ROW_FIELDS = new Set([
  'upstreamProducers',
  'routesDesignCorrections',
  'continuesAcrossBudget',
]);

function frozenBeforeTheFields(config: GateCycleStepConfig): GateCycleStepConfig {
  return Object.fromEntries(
    Object.entries(config).filter(([key]) => !LEVEL_ROW_FIELDS.has(key)),
  ) as unknown as GateCycleStepConfig;
}

// The final gate's row config.
function finalRow(definition: DefinitionSnapshot): GateCycleStepConfig {
  const row = definition.cr.steps.find(
    (step) =>
      step.kind === 'gate_cycle' && step.config.validatorActivityTypes.includes('cr_reviewer'),
  );
  if (row?.kind !== 'gate_cycle') throw new Error('no final row');
  return row.config;
}

const byName = (a: string, b: string): number => a.localeCompare(b);

function resolved(definition?: DefinitionSnapshot): NamedPriorOutputDirective[] {
  return crReviewer.contextRequirements
    .filter((requirement) => requirement.kind === 'prior_output')
    .flatMap((directive) =>
      priorOutputDirectivesAt(directive as PriorOutputDirective, crReviewer.type, definition),
    );
}

describe("the final review's prior outputs, by the sides of its gate", () => {
  it('declares no level activity type: its doers are the sides of the final gate', () => {
    const named = crReviewer.contextRequirements.flatMap((requirement) =>
      requirement.kind === 'prior_output' && requirement.activity_type !== undefined
        ? [requirement.activity_type]
        : [],
    );
    expect(named).toEqual(['phase_committer', 'request_intake', 'design_triage']);
  });

  it('resolve to the directives it named before, on the tables that ran it', () => {
    expect(resolved()).toEqual(NAMED_BEFORE);
    expect(resolved(withFinalReviewGate())).toEqual(NAMED_BEFORE);
  });

  it('resolve the same on a final row frozen before it carried its level’s fields', () => {
    expect(resolved(withFinalRow(frozenBeforeTheFields))).toEqual(NAMED_BEFORE);
  });

  it('resolve the same on a final row frozen with the final review as its own inert producer', () => {
    const inert = withFinalRow((config) => ({
      ...frozenBeforeTheFields(config),
      producerActivityType: crReviewer.type,
    }));
    expect(resolved(inert)).toEqual(NAMED_BEFORE);
  });

  it('show each attested doer as its answers only, as before', () => {
    const views = new Map(Object.entries(activityPriorOutputPrompt(crReviewer.type)));
    for (const doer of ['solution_architect', 'detailed_design', 'release_planner', 'developer']) {
      expect(views.get(doer), doer).toEqual(ANSWERS_ONLY);
    }
    expect([...views.keys()].toSorted(byName)).toEqual(
      [
        'design_triage',
        'detailed_design',
        'developer',
        'phase_committer',
        'release_planner',
        'solution_architect',
      ].toSorted(byName),
    );
  });

  it("sends a functional area finding back to the developer's level's doer", () => {
    const [reason] = functionalAreaReasons({
      beforePr: [
        { rule: 'functional_area_off_list', message: 'off the list', items: ['src/a.ts → x'] },
      ],
    } as never);
    expect(reason?.producer).toBe(developerLevel.doer);
    expect(reason?.producer).toBe('developer');
  });
});

describe('reviewedSidesOfGate', () => {
  it("is a row's producer and its upstream producers, else the legacy upstream", () => {
    const sides = {
      reviewed: 'developer',
      upstream: ['solution_architect', 'detailed_design', 'release_planner'],
    };
    expect(reviewedSidesOfGate(finalRow(withFinalReviewGate()))).toEqual(sides);
    expect(reviewedSidesOfGate(frozenBeforeTheFields(finalRow(withFinalReviewGate())))).toEqual(
      sides,
    );
  });

  it('reads the developer and its legacy upstream for a gate whose producer reviews itself', () => {
    const inert = {
      ...frozenBeforeTheFields(finalRow(withFinalReviewGate())),
      producerActivityType: crReviewer.type,
    };
    expect(reviewedSidesOfGate(inert)).toEqual({
      reviewed: 'developer',
      upstream: ['solution_architect', 'detailed_design', 'release_planner'],
    });
  });

  it("keeps a review gate's own producer: the phase's code review", () => {
    const codeReview = withFinalReviewGate().phase.steps.find((step) => step.kind === 'gate_cycle');
    if (codeReview?.kind !== 'gate_cycle') throw new Error('no phase gate');
    expect(reviewedSidesOfGate(codeReview.config).reviewed).toBe(
      codeReview.config.producerActivityType,
    );
  });
});
