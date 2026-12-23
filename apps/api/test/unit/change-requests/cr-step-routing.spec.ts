// The `default-cr` step table (`core/pipeline/step-tables.ts`), pinned.
//
// The table has no branches: a triage that picks the LEVEL of design, then the
// design and its review, then planning, phases and the merge gate. A design
// always runs. This spec is what makes inserting or reordering a step a
// conscious edit rather than a silent one.
//
// Intake is no step of a CR (stage 2, chunks 4c and 4h): a CR arrives with its
// intake result and starts at design, so the table starts at index 1. Every
// row keeps its literal index, so the step indexes a CR has recorded keep
// their meaning.

import { describe, expect, it } from 'vitest';

import { CR_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';

function step(stepIndex: number) {
  return CR_STEPS.find((row) => row.stepIndex === stepIndex);
}

// mvp-rework 07 (design split): the detailed design (4) and its gate (5) after the high-level
// design's. mvp-rework 08 (planner): the planning triage leaves, the planner at 6 slices, and every
// later row moves up by one. test-determination 3.3: the test decision at 6, after the detailed
// design's gate, and every later row moves down by one — the 13-row table.
const EXPECTED: [number, string, string | undefined][] = [
  [1, 'activity', 'design_triage'],
  [2, 'activity', 'solution_architect'],
  [3, 'gate_cycle', undefined],
  [4, 'activity', 'detailed_design'],
  [5, 'gate_cycle', undefined],
  [6, 'activity', 'test_determination'],
  [7, 'activity', 'release_planner'],
  [8, 'gate_cycle', undefined],
  [9, 'child_workflow', undefined],
  [10, 'gate_cycle', undefined],
  [11, 'activity', 'preview_deploy'],
  [12, 'activity', 'integration_review'],
  [13, 'activity', 'cr_closer'],
];

describe('the seeded CR step table', () => {
  it('is exactly the pinned shape — re-indexing must be a conscious edit', () => {
    expect(CR_STEPS.map((s) => [s.stepIndex, s.kind, s.activityType])).toEqual(EXPECTED);
  });

  // five-signal-design-triage Phase 3: the budget follows the assurance level,
  // not the triage's `depth` word. The table says only that this gate offers
  // the discount; what earns it is the level.
  it('offers the design review the L1 discount, and no longer keys it on depth', () => {
    const gate = step(3)?.config as {
      discountable?: boolean;
      depth_overrides?: Record<string, unknown>;
      max_cycles?: number;
      on_exhausted?: string;
      level_source?: number;
    };
    expect(gate.discountable).toBe(true);
    expect(gate.depth_overrides).toBeUndefined();
    // The stated budget is what every level above the discount runs.
    expect(gate.max_cycles).toBe(5);
    expect(gate.on_exhausted).toBe('block');
    // The base level is read from step 1 — which must be the triage.
    expect(gate.level_source).toBe(1);
    expect(step(1)?.activityType).toBe('design_triage');
  });

  it('tells the planner a detailed design ran, rather than leaving it to infer', () => {
    expect(step(7)?.activityType).toBe('release_planner');
    const planning = step(7)?.config as {
      parameters?: Record<string, unknown>;
      step_sources?: string[];
    };
    expect(planning.parameters).toEqual({ detailedDesign: true });
    expect(planning.step_sources).toEqual(['test_determination']);
  });

  it('decides the tests at step 6, skipped at a minimal triage as the detailed design is', () => {
    const row = step(6);
    expect(row?.kind).toBe('activity');
    expect(row?.config).toEqual({
      status_on_entry: 'planning',
      skip_at_depth: { source_step: 1, depths: ['minimal'] },
      upstream_through_level: 'detailed_design',
      selects_tests: true,
    });
    expect((step(4)?.config as { skip_at_depth?: unknown }).skip_at_depth).toEqual({
      source_step: 1,
      depths: ['minimal'],
    });
  });

  it('reviews the plan at gate 8, the planner its producer', () => {
    const gate = step(8)?.config as { producer_activity_type?: string; step_sources?: string[] };
    expect(gate.producer_activity_type).toBe('release_planner');
    expect(gate.step_sources).toEqual(['test_determination']);
  });

  // mvp-rework 07 (design split): the detailed design's own gate, one reviewer per level, its
  // base level read from the triage like the high-level design's.
  it('reviews the detailed design at gate 5, one reviewer per level', () => {
    const gate = step(5)?.config as {
      producer_activity_type?: string;
      validators_by_level?: Record<string, string[]>;
      level_source?: number;
      max_cycles?: number;
      on_exhausted?: string;
      discountable?: boolean;
      status_on_entry?: string;
    };
    expect(gate.producer_activity_type).toBe('detailed_design');
    expect(gate.validators_by_level).toEqual({
      '1': ['detailed_design_review_l1'],
      '2': ['detailed_design_review_l2'],
      '3': ['detailed_design_review_l3'],
    });
    expect(gate.level_source).toBe(1);
    expect(step(1)?.activityType).toBe('design_triage');
    expect(gate.max_cycles).toBe(5);
    expect(gate.on_exhausted).toBe('block');
    expect(gate.discountable).toBe(true);
    expect(gate.status_on_entry).toBe('design_review');
  });

  // designed-tests-decide-merge-gate-runs-check 2.3: the merge gate is the repository's checks
  // alone. A red check goes back to the developer as a fix and the checks run again. Its id,
  // index, producer, completion input, cycle budget and status are the final review gate's, so
  // a redo can take it from a frozen table.
  it('runs the checks alone at the merge gate, step 10, and sends a red check to the developer', () => {
    const row = step(10);
    expect(row?.kind).toBe('gate_cycle');
    expect(row?.config).toEqual({
      status_on_entry: 'final_review',
      producer_activity_type: 'developer',
      validator_activity_types: ['local_verification'],
      max_cycles: 4,
      cycle_budget: 'final_review',
      on_block: 'notify_human',
      on_exhausted: 'block',
      label: 'Final check (merge gate)',
      // Its producer's level's declaration (plan-review-on-the-shared-doer-reviewer-base 5.2): the
      // developer's upstream, no correction routing, the fix's budget continuation.
      upstream_producers: ['solution_architect', 'detailed_design', 'release_planner'],
      routes_design_corrections: false,
      continues_across_budget: true,
      completion_policy: {
        revision: 'completion-v1',
        sources: ['requirement', 'obligation', 'plan', 'verification', 'scope', 'authorization'],
      },
      completion_input: { level: 'developer', aggregate: true, consumers: ['local_verification'] },
      step_sources: ['test_determination'],
    });
    expect(step(9)?.kind).toBe('child_workflow');
  });
});
