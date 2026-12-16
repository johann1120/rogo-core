import { describe, expect, it } from 'vitest';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { stopIndexOf } from '../../../src/change-requests/infrastructure/temporal/workflows/stop-point.js';

const base = (stepIndex: number) => ({
  id: `step-${stepIndex}`,
  stepIndex,
  nextStepIndex: stepIndex + 1,
});

describe('release_planner stop boundary', () => {
  it('stops after the planner review gate and before implementation', () => {
    const steps: WorkflowStepRow[] = [
      { ...base(0), kind: 'activity', activityType: 'release_planner', config: {} },
      {
        ...base(1),
        kind: 'gate_cycle',
        activityType: null,
        config: {
          producerActivityType: 'release_planner',
          validatorActivityTypes: ['plan_review_l2'],
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
        },
      },
      {
        ...base(2),
        kind: 'child_workflow',
        activityType: null,
        config: { workflowKind: 'phase', iterateOver: 'phases' },
      },
    ];
    expect(stopIndexOf(steps, 'release_planner')).toBe(2);
  });
  it('has no boundary in a frozen definition without the planner', () => {
    expect(stopIndexOf([], 'release_planner')).toBeNull();
  });
});
