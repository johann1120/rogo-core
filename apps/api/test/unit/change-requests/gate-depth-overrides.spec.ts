import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// Design-stage req §9 / §31 — scaling the design review to the design depth,
// and the one-way door that refuses to be scaled.
//
// `runGateCycle` is driven directly with scripted activity results: no
// Temporal, no worker, no clock. What is under test is the decision — how
// many cycles the gate runs, and what it does when they are spent — which is
// pure given the durable step results.

import { beforeEach, describe, expect, it } from 'vitest';

import type {
  StepExecutionResult,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import { gateCycleStepConfigSchema } from '../../../src/change-requests/core/domain/workflow-config-schemas.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
  PublishEventInput,
} from '../../../src/change-requests/infrastructure/temporal/activities/index.js';
import type { HumanStepResolver } from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';

// No person is expected in these runs: a wait would be a bug.
const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // nothing to clear: no person waits in these runs
  },
};
const runGate = (
  ...args: [
    Parameters<typeof runGateCycle>[0],
    Parameters<typeof runGateCycle>[1],
    Parameters<typeof runGateCycle>[2],
    Parameters<typeof runGateCycle>[3],
  ]
) => runGateCycle(...args, NO_HUMAN, () => true);

const DEPTH_OVERRIDES = {
  source_step: 1,
  // Two, matching `core/pipeline/step-tables.ts`: cycle 1 reviews, the producer revises, cycle
  // 2 re-reviews. At one cycle the producer never answers the review at all.
  overrides: { minimal: { max_cycles: 2, on_exhausted: 'pass' } },
};

function gateStep(
  overrides?: typeof DEPTH_OVERRIDES,
): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  return {
    id: 'gate-1',
    stepIndex: 10,
    nextStepIndex: 11,
    kind: 'gate_cycle',
    activityType: null,
    config: gateCycleStepConfigSchema.parse({
      producer_activity_type: 'solution_architect',
      validator_activity_types: ['design_review_l1'],
      max_cycles: 3,
      on_block: 'notify_human',
      on_exhausted: 'block',
      ...(overrides !== undefined && { depth_overrides: overrides }),
    }),
  };
}

// five-signal-design-triage Phase 3: a gate that offers the L1 discount and
// says nothing about depth. What earns the discount is the ASSURANCE LEVEL the
// triage hoisted, not the word it put in `depth`.
function discountableGateStep(): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  return {
    id: 'gate-1',
    stepIndex: 10,
    nextStepIndex: 11,
    kind: 'gate_cycle',
    activityType: null,
    config: gateCycleStepConfigSchema.parse({
      producer_activity_type: 'solution_architect',
      validator_activity_types: ['design_review_l1'],
      max_cycles: 3,
      on_block: 'notify_human',
      on_exhausted: 'block',
      discountable: true,
      level_source: 1,
    }),
  };
}

// Step 1 is the triage; whatever it hoisted is what the override reads.
function triageResults(
  outputData: Record<string, unknown> | null,
  designOutput?: Record<string, unknown>,
): Map<number, StepExecutionResult> {
  const results = new Map<number, StepExecutionResult>([
    [1, { status: 'success', activityRecordIds: [], outputData }],
  ]);
  if (designOutput !== undefined) {
    results.set(7, { status: 'success', activityRecordIds: [], outputData: designOutput });
  }
  return results;
}

let calls: string[];
let events: { type: string; data: Record<string, unknown> }[];
let reviseOutputs: Record<string, unknown>[];

// Every reviewer rejects, so the gate always runs to exhaustion — which is
// exactly the behaviour under test.
function rejectingExecute(input: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> {
  calls.push(input.activityType);
  const isValidator = input.activityType === 'design_review_l1';
  // Only a PRODUCER call consumes a scripted revise output — the validators
  // reject unconditionally.
  const revised = isValidator ? undefined : reviseOutputs.shift();
  return Promise.resolve({
    activityRecordId: `rec-${String(calls.length)}`,
    result: {
      status: 'success',
      artifacts: [],
      outputData: isValidator
        ? {
            shape: 'review_decision',
            summary: 'no',
            decision: 'rejected',
            comments: 'fix it',
            issues: [],
          }
        : {
            shape: 'structured',
            summary: 'design',
            contractId: 'solution_design@1',
            payload: {},
            documents: [],
            ...revised,
          },
    },
  });
}

// Same rejection, but structured with only question comments: a `revise`
// is a must-fix by its verdict (Phase 10), so this parks like any other
// rejection — the comment kinds are advisory metadata, never the decision.
function advisoryExecute(input: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> {
  calls.push(input.activityType);
  const isValidator = input.activityType === 'design_review_l1';
  const revised = isValidator ? undefined : reviseOutputs.shift();
  return Promise.resolve({
    activityRecordId: `rec-${String(calls.length)}`,
    result: {
      status: 'success',
      artifacts: [],
      outputData: isValidator
        ? {
            shape: 'structured',
            summary: 'questions only',
            contractId: 'design_review@1',
            decision: 'rejected',
            comments: 'questions',
            payload: {
              verdict: 'revise',
              revisionId: 1,
              conditions: [],
              mustAnswer: [],
              comments: [
                {
                  id: 'c1',
                  doc: 'design/design.md',
                  sectionId: 'Coverage',
                  comment: ['Why this order?'],
                  kind: 'question',
                },
              ],
            },
            documents: [],
          }
        : {
            shape: 'structured',
            summary: 'design',
            contractId: 'solution_design@1',
            payload: {},
            documents: [],
            ...revised,
          },
    },
  });
}

function publish(input: Omit<PublishEventInput, 'eventId'>): Promise<void> {
  events.push({ type: input.type, data: input.data });
  return Promise.resolve();
}

function state(stepResults: Map<number, StepExecutionResult>) {
  return { correlationId: 'corr', changeRequestId: 'cr-1', currentPhaseId: null, stepResults };
}

beforeEach(() => {
  calls = [];
  events = [];
  reviseOutputs = [];
});

describe('without depth overrides', () => {
  it('runs the full cycle count and blocks — byte-identical to the historic gate', async () => {
    const result = await runGate(
      state(triageResults({ depth: 'minimal' })),
      gateStep(),
      rejectingExecute,
      publish,
    );
    expect(result.status).toBe('blocked');
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
    expect(events.some((e) => e.type === 'cr.gate.escalated')).toBe(false);
  });
});

describe('the budget follows the assurance level (Phase 3)', () => {
  it('runs the shortened, pass-on-exhaust budget at L1 whatever the depth says', async () => {
    const result = await runGate(
      state(triageResults({ depth: 'full', assuranceLevel: 1 })),
      discountableGateStep(),
      advisoryExecute,
      publish,
    );
    // Two cycles, and a `revise` still refuses to be waved through.
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(2);
    expect(result.status).toBe('blocked');
  });

  it('runs the stated budget at L2, whatever the depth says', async () => {
    const result = await runGate(
      state(triageResults({ depth: 'minimal', assuranceLevel: 2 })),
      discountableGateStep(),
      rejectingExecute,
      publish,
    );
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
    expect(result.status).toBe('blocked');
  });

  // A one-way door raises the level to 3, so it cannot reach the discount at
  // all — the old explicit "discard the override" branch is now a property of
  // the level rather than a special case beside it.
  it('gives a one-way door the full budget without a discard branch', async () => {
    await runGate(
      state(triageResults({ depth: 'minimal', assuranceLevel: 1, oneWayDoor: true })),
      discountableGateStep(),
      rejectingExecute,
      publish,
    );
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
  });

  it('leaves a gate that offers no discount on its stated budget at L1', async () => {
    await runGate(
      state(triageResults({ depth: 'minimal', assuranceLevel: 1 })),
      gateStep(),
      rejectingExecute,
      publish,
    );
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
  });
});

describe('with depth overrides', () => {
  // Phase 10 — a must-fix is the reviewer's VERDICT, not a comment kind: a
  // `revise` whose comments are all questions is still a revise, and the
  // shortened, pass-on-exhaustion gate still refuses to wave it through.
  it('runs the shortened cycle count and still blocks on a revise, whatever its comment kinds', async () => {
    const result = await runGate(
      state(triageResults({ depth: 'minimal' })),
      gateStep(DEPTH_OVERRIDES),
      advisoryExecute,
      publish,
    );
    expect(result.status).toBe('blocked');
    expect(result.errorMessage).toContain('must-fix');
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(2);
  });

  it('publishes the exhaustion with passed:false and mustFixOutstanding:true for that revise', async () => {
    await runGate(
      state(triageResults({ depth: 'minimal' })),
      gateStep(DEPTH_OVERRIDES),
      advisoryExecute,
      publish,
    );
    const maxCycles = events.find((e) => e.type === 'cr.gate.max_cycles');
    expect(maxCycles?.data['passed']).toBe(false);
    expect(maxCycles?.data['mustFixOutstanding']).toBe(true);
  });

  // The bug this rule exists for: a reviewer returned `revise` with three
  // must-fix comments, the shortened cycle count ran out, and the gate
  // reported success straight into planning. `pass` is for advisory reviews.
  it('refuses to pass on exhaustion while a must-fix is outstanding', async () => {
    const result = await runGate(
      state(triageResults({ depth: 'minimal' })),
      gateStep(DEPTH_OVERRIDES),
      rejectingExecute,
      publish,
    );
    expect(result.status).toBe('blocked');
    expect(result.errorMessage).toContain('must-fix');
    const maxCycles = events.find((e) => e.type === 'cr.gate.max_cycles');
    expect(maxCycles?.data['passed']).toBe(false);
  });

  it('leaves depth full alone — no override is declared for it', async () => {
    const result = await runGate(
      state(triageResults({ depth: 'full' })),
      gateStep(DEPTH_OVERRIDES),
      rejectingExecute,
      publish,
    );
    expect(result.status).toBe('blocked');
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
  });

  it('ignores the override when the triage step recorded no depth at all', async () => {
    const result = await runGate(
      state(triageResults({ shape: 'document', summary: 'prose' })),
      gateStep(DEPTH_OVERRIDES),
      rejectingExecute,
      publish,
    );
    expect(result.status).toBe('blocked');
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
  });
});

describe('one-way door escalation (req §31)', () => {
  it('discards the minimal override when the design already recorded one', async () => {
    const result = await runGate(
      state(triageResults({ depth: 'minimal' }, { depth: 'minimal', oneWayDoor: true })),
      gateStep(DEPTH_OVERRIDES),
      rejectingExecute,
      publish,
    );
    expect(result.status).toBe('blocked');
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
    const escalated = events.filter((e) => e.type === 'cr.gate.escalated');
    expect(escalated).toHaveLength(1);
    expect(escalated[0]?.data).toMatchObject({ reason: 'one_way_door', discardedDepth: 'minimal' });
  });

  it('escalates mid-gate when a revise turn introduces the first one-way door', async () => {
    // A two-cycle override, so there IS a revise turn between them. The
    // design starts reversible and the revise introduces the door — the gate
    // must then run its full three cycles, not the two it was scaled to.
    reviseOutputs = [{ depth: 'minimal', oneWayDoor: true }];
    const result = await runGate(
      state(triageResults({ depth: 'minimal' })),
      gateStep({ source_step: 1, overrides: { minimal: { max_cycles: 2, on_exhausted: 'pass' } } }),
      rejectingExecute,
      publish,
    );
    expect(result.status).toBe('blocked');
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
    expect(events.filter((e) => e.type === 'cr.gate.escalated')).toHaveLength(1);
  });

  it('announces the escalation exactly once, however many cycles follow', async () => {
    await runGate(
      state(triageResults({ depth: 'minimal' }, { oneWayDoor: true })),
      gateStep(DEPTH_OVERRIDES),
      rejectingExecute,
      publish,
    );
    expect(events.filter((e) => e.type === 'cr.gate.escalated')).toHaveLength(1);
  });
});

// Plan 2.4: the gate reads the routing facts through `projectStepOutput` — a level record's
// `forWorkflow` part first, a flat record's top level after — and a record that states them in
// the part runs the gate exactly as one that states them flat.
describe('routing facts read from a forWorkflow part', () => {
  it("reads the override depth from the source step's forWorkflow", async () => {
    const result = await runGate(
      state(triageResults({ forWorkflow: { depth: 'minimal' } })),
      gateStep(DEPTH_OVERRIDES),
      rejectingExecute,
      publish,
    );
    expect(result.status).toBe('blocked');
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(2);
  });

  it("lets forWorkflow's depth win over a top-level one", async () => {
    await runGate(
      state(triageResults({ depth: 'minimal', forWorkflow: { depth: 'full' } })),
      gateStep(DEPTH_OVERRIDES),
      rejectingExecute,
      publish,
    );
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
  });

  it('sees a one-way door a durable step result holds in forWorkflow', async () => {
    const result = await runGate(
      state(triageResults({ depth: 'minimal' }, { forWorkflow: { oneWayDoor: true } })),
      gateStep(DEPTH_OVERRIDES),
      rejectingExecute,
      publish,
    );
    expect(result.status).toBe('blocked');
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
    const escalated = events.filter((e) => e.type === 'cr.gate.escalated');
    expect(escalated).toHaveLength(1);
    expect(escalated[0]?.data).toMatchObject({ reason: 'one_way_door', discardedDepth: 'minimal' });
  });

  it('sees a one-way door a revise output holds in forWorkflow', async () => {
    reviseOutputs = [{ forWorkflow: { depth: 'minimal', oneWayDoor: true } }];
    const result = await runGate(
      state(triageResults({ depth: 'minimal' })),
      gateStep({ source_step: 1, overrides: { minimal: { max_cycles: 2, on_exhausted: 'pass' } } }),
      rejectingExecute,
      publish,
    );
    expect(result.status).toBe('blocked');
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
    expect(events.filter((e) => e.type === 'cr.gate.escalated')).toHaveLength(1);
  });

  it('reads the L1 discount from a forWorkflow assurance level, and no door raises it there', async () => {
    const result = await runGate(
      state(triageResults({ forWorkflow: { depth: 'full', assuranceLevel: 1 } })),
      discountableGateStep(),
      advisoryExecute,
      publish,
    );
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(2);
    expect(result.status).toBe('blocked');
    calls = [];
    await runGate(
      state(triageResults({ forWorkflow: { assuranceLevel: 1, oneWayDoor: true } })),
      discountableGateStep(),
      rejectingExecute,
      publish,
    );
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(3);
  });

  it('does not see a door forWorkflow states as false over a flat true', async () => {
    await runGate(
      state(
        triageResults(
          { depth: 'minimal' },
          { oneWayDoor: true, forWorkflow: { oneWayDoor: false } },
        ),
      ),
      gateStep(DEPTH_OVERRIDES),
      advisoryExecute,
      publish,
    );
    expect(calls.filter((c) => c === 'design_review_l1')).toHaveLength(2);
    expect(events.some((e) => e.type === 'cr.gate.escalated')).toBe(false);
  });
});
