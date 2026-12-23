// Operator redo — resolving "the step I clicked" to the step index the
// workflow understands.
//
// The case worth a test is the reviewer: `design_review_l1` is not a step, it
// is a validator INSIDE a gate cycle. A resolver that only matched
// `kind: 'activity'` would find nothing for every reviewer in the pipeline —
// and a reviewer is the thing people most want to redo, because it is the
// thing that most often fails.

import { describe, expect, it } from 'vitest';

import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { findRedoStepIndex } from '../../../src/change-requests/features/control.js';

const STEPS: WorkflowStepRow[] = [
  {
    id: 's0',
    stepIndex: 0,
    kind: 'activity',
    activityType: 'request_intake',
    config: { statusOnEntry: 'design' },
  },
  {
    id: 's1',
    stepIndex: 1,
    kind: 'activity',
    activityType: 'solution_architect',
    config: { statusOnEntry: 'design' },
  },
  {
    id: 's2',
    stepIndex: 2,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      label: 'Design review',
      maxCycles: 3,
      onBlock: 'notify_human',
      onExhausted: 'block',
      statusOnEntry: 'design_review',
      producerActivityType: 'solution_architect',
      validatorActivityTypes: ['design_review_l1'],
    },
  },
  {
    id: 's3',
    stepIndex: 3,
    kind: 'activity',
    activityType: 'planning_triage',
    config: { statusOnEntry: 'planning' },
  },
] as unknown as WorkflowStepRow[];

describe('findRedoStepIndex', () => {
  it('resolves a plain activity to its own step', () => {
    expect(findRedoStepIndex(STEPS, 'planning_triage')).toBe(3);
  });

  it('resolves a reviewer to the gate cycle that hosts it', () => {
    expect(findRedoStepIndex(STEPS, 'design_review_l1')).toBe(2);
  });

  it('prefers the activity step over the gate that names it as producer', () => {
    // solution_architect is BOTH step 1 and the gate's producer. Redoing it
    // must re-run the design, not drop the operator into the review gate.
    expect(findRedoStepIndex(STEPS, 'solution_architect')).toBe(1);
  });

  it('returns null for an activity this definition never runs', () => {
    expect(findRedoStepIndex(STEPS, 'code_review_l1')).toBeNull();
  });

  // Stage 4, 9a "Redo the implementation": a target of its own, the phases
  // step's index; the signal is unchanged.
  // mvp-rework 07 (design split): the phases step moved from 7 to 9; 08 (planner): to 8;
  // test-determination 3.3: back to 9.
  it('resolves `implementation` to the phases step', () => {
    expect(findRedoStepIndex(buildDefaultDefinition('cr').steps, 'implementation')).toBe(9);
    expect(findRedoStepIndex(STEPS, 'implementation')).toBeNull();
  });
});
