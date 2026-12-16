import { describe, expect, it } from 'vitest';

import {
  activityStepConfigSchema,
  childWorkflowStepConfigSchema,
  gateCycleStepConfigSchema,
} from '../../../src/change-requests/core/domain/workflow-config-schemas.js';

describe('workflow-config schemas (snake_case → camelCase)', () => {
  it('activityStepConfigSchema parses status_on_entry and knows no retry policy', () => {
    const parsed = activityStepConfigSchema.parse({ status_on_entry: 'design' });
    expect(parsed).toEqual({ statusOnEntry: 'design' });
    // `on_failed` is gone (architecture-review Phase 5): a failed step parks
    // the CR; there is no per-step retry loop to configure. The schema drops
    // the key rather than resurrecting it.
    expect(activityStepConfigSchema.parse({ on_failed: { rerun_step: 1, max: 2 } })).toEqual({});
  });

  it('activityStepConfigSchema accepts empty object', () => {
    const parsed = activityStepConfigSchema.parse({});
    expect(parsed).toEqual({});
  });

  it('gateCycleStepConfigSchema applies defaults and converts keys', () => {
    const parsed = gateCycleStepConfigSchema.parse({
      producer_activity_type: 'solution_architect',
      validator_activity_types: ['design_review_l1'],
      // Explicit on every gate (Phase 10): no default for this one.
      on_exhausted: 'block',
    });
    expect(parsed).toEqual({
      producerActivityType: 'solution_architect',
      validatorActivityTypes: ['design_review_l1'],
      maxCycles: 5,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    });
  });

  it('gateCycleStepConfigSchema refuses a gate that does not say what exhaustion does', () => {
    expect(() =>
      gateCycleStepConfigSchema.parse({
        producer_activity_type: 'solution_architect',
        validator_activity_types: ['design_review_l1'],
      }),
    ).toThrow();
  });

  // Everything else the gate needs is there, so the empty list is the only thing refused.
  it('gateCycleStepConfigSchema rejects empty validator list', () => {
    const parsed = gateCycleStepConfigSchema.safeParse({
      producer_activity_type: 'x',
      validator_activity_types: [],
      on_exhausted: 'block',
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([['validator_activity_types']]);
  });

  it('childWorkflowStepConfigSchema converts keys', () => {
    const parsed = childWorkflowStepConfigSchema.parse({
      status_on_entry: 'implementation',
      workflow_kind: 'phase',
      iterate_over: 'phases',
    });
    expect(parsed).toEqual({
      statusOnEntry: 'implementation',
      workflowKind: 'phase',
      iterateOver: 'phases',
    });
  });
});
