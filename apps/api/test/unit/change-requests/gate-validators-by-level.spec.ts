import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// The gate selects its reviewers by assurance level (review-levels Phase 3).
//
// Driven the same way as `gate-depth-overrides.spec.ts`: `runGateCycle` with
// scripted activity results, no Temporal and no clock. What is under test is
// WHO gets called — which is the entire mechanism the levels rest on, and
// which `depth_overrides` could never do (it keys on depth and can change
// only cycle counts).

import { beforeEach, describe, expect, it } from 'vitest';

import {
  ASSURANCE_LEVEL_KEY,
  ASSURANCE_PINNED_KEY,
} from '../../../src/change-requests/core/domain/assurance-level.js';
import type {
  StepExecutionResult,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import { gateCycleStepConfigSchema } from '../../../src/change-requests/core/domain/workflow-config-schemas.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  assuranceHoist,
  type HumanStepResolver,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // nothing to clear: no person waits in these runs
  },
};

const BY_LEVEL = {
  '1': ['review_l1'],
  '2': ['review_l2'],
  '3': ['review_l3'],
};

function gateStep(
  config: Record<string, unknown>,
): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  return {
    id: 'gate-1',
    stepIndex: 10,
    nextStepIndex: 11,
    kind: 'gate_cycle',
    activityType: null,
    config: gateCycleStepConfigSchema.parse({
      producer_activity_type: 'producer',
      max_cycles: 1,
      on_block: 'notify_human',
      on_exhausted: 'block',
      ...config,
    }),
  };
}

function results(
  entries: [number, Record<string, unknown> | null][],
): Map<number, StepExecutionResult> {
  return new Map(
    entries.map(([index, outputData]) => [
      index,
      { status: 'success' as const, activityRecordIds: [], outputData },
    ]),
  );
}

let calls: string[];

// Everyone approves: the gate finishes in one cycle and the call list IS the
// answer to "who reviewed".
function approvingExecute(input: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> {
  calls.push(input.activityType);
  return Promise.resolve({
    activityRecordId: `rec-${String(calls.length)}`,
    result: {
      status: 'success',
      artifacts: [],
      outputData: {
        shape: 'review_decision',
        summary: 'ok',
        decision: 'approved',
        comments: '',
        issues: [],
      },
    },
  });
}

const noEvents = (): Promise<void> => Promise.resolve();

// The gate every "which level ran?" test uses: level from step 1, one
// reviewer per level.
const LEVEL_SOURCED = { validators_by_level: BY_LEVEL, level_source: 1 };

async function runAt(
  stepResults: Map<number, StepExecutionResult>,
  config: Record<string, unknown> = LEVEL_SOURCED,
  inheritedAssurance?: Record<string, unknown> | null,
): Promise<string[]> {
  await runGateCycle(
    {
      correlationId: 'corr-1',
      changeRequestId: 'cr-1',
      currentPhaseId: null,
      stepResults,
      ...(inheritedAssurance === undefined ? {} : { inheritedAssurance }),
    },
    gateStep(config),
    approvingExecute,
    noEvents,
    NO_HUMAN,
    () => true,
  );
  return calls;
}

beforeEach(() => {
  calls = [];
});

describe('validators_by_level', () => {
  it('runs the L2 reviewers when nothing hoisted a level — L2 is the floor', async () => {
    expect(await runAt(results([[1, { depth: 'minimal' }]]))).toEqual(['review_l2']);
  });

  it('runs the L1 reviewer when the level source granted the discount', async () => {
    expect(await runAt(results([[1, { [ASSURANCE_LEVEL_KEY]: 1 }]]))).toEqual(['review_l1']);
  });

  it('runs the L3 reviewers when the level source escalated', async () => {
    expect(await runAt(results([[1, { [ASSURANCE_LEVEL_KEY]: 3 }]]))).toEqual(['review_l3']);
  });

  it('raises to L3 on a one-way door, whatever the source said', async () => {
    const stepResults = results([
      [1, { [ASSURANCE_LEVEL_KEY]: 1 }],
      [2, { oneWayDoor: true }],
    ]);
    expect(await runAt(stepResults)).toEqual(['review_l3']);
  });

  it('does not raise a pinned level, not even for a one-way door', async () => {
    const stepResults = results([
      [1, { [ASSURANCE_LEVEL_KEY]: 1, [ASSURANCE_PINNED_KEY]: true }],
      [2, { oneWayDoor: true }],
    ]);
    expect(await runAt(stepResults)).toEqual(['review_l1']);
  });

  it('reads only the named step when level_source is set', async () => {
    // Step 2 hoists L3, but the gate was told step 1 carries the level.
    const stepResults = results([
      [1, { [ASSURANCE_LEVEL_KEY]: 1 }],
      [2, { [ASSURANCE_LEVEL_KEY]: 3 }],
    ]);
    expect(await runAt(stepResults)).toEqual(['review_l1']);
  });

  it('scans every result when no level_source is named', async () => {
    const stepResults = results([
      [1, { [ASSURANCE_LEVEL_KEY]: 1 }],
      [2, { [ASSURANCE_LEVEL_KEY]: 3 }],
    ]);
    expect(await runAt(stepResults, { validators_by_level: BY_LEVEL })).toEqual(['review_l3']);
  });

  it('falls back to the declared list for a gate that names no levels', async () => {
    expect(
      await runAt(results([[1, { [ASSURANCE_LEVEL_KEY]: 3 }]]), {
        validator_activity_types: ['only_reviewer'],
      }),
    ).toEqual(['only_reviewer']);
  });
});

// Plan 2.4: the level, its pin and the door read from a level record's `forWorkflow` part, a flat
// record's top level after (`projectStepOutput`, through `hoistedAssuranceLevel`).
describe('validators_by_level over forWorkflow facts', () => {
  it('runs the level the source states in forWorkflow', async () => {
    expect(await runAt(results([[1, { forWorkflow: { assuranceLevel: 1 } }]]))).toEqual([
      'review_l1',
    ]);
  });

  it("lets forWorkflow's level win over a top-level one", async () => {
    expect(
      await runAt(results([[1, { [ASSURANCE_LEVEL_KEY]: 3, forWorkflow: { assuranceLevel: 1 } }]])),
    ).toEqual(['review_l1']);
  });

  it('raises to L3 on a forWorkflow one-way door, and holds a forWorkflow pin', async () => {
    expect(
      await runAt(
        results([
          [1, { forWorkflow: { assuranceLevel: 1 } }],
          [2, { forWorkflow: { oneWayDoor: true } }],
        ]),
      ),
    ).toEqual(['review_l3']);
    calls = [];
    expect(
      await runAt(
        results([
          [1, { forWorkflow: { assuranceLevel: 1, assuranceLevelPinned: true } }],
          [2, { forWorkflow: { oneWayDoor: true } }],
        ]),
      ),
    ).toEqual(['review_l1']);
  });

  it('hoists a forWorkflow level for a phase gate as it hoists a flat one', () => {
    expect(assuranceHoist(results([[1, { forWorkflow: { assuranceLevel: 3 } }]]))).toEqual(
      assuranceHoist(results([[1, { [ASSURANCE_LEVEL_KEY]: 3 }]])),
    );
  });
});

describe('a phase gate inherits the CR-level answer', () => {
  it('uses the inherited level when its own results hoisted none', async () => {
    const inherited = assuranceHoist(results([[1, { [ASSURANCE_LEVEL_KEY]: 3 }]]));
    expect(
      await runAt(
        results([[0, { shape: 'document' }]]),
        { validators_by_level: BY_LEVEL },
        inherited,
      ),
    ).toEqual(['review_l3']);
  });

  it('lets the phase raise the inherited level, never lower it', async () => {
    const inherited = assuranceHoist(results([[1, { [ASSURANCE_LEVEL_KEY]: 1 }]]));
    const phaseResults = results([[1, { [ASSURANCE_LEVEL_KEY]: 3, touchedAreas: ['payments'] }]]);
    expect(await runAt(phaseResults, { validators_by_level: BY_LEVEL }, inherited)).toEqual([
      'review_l3',
    ]);
  });

  it('hoists nothing when nothing upstream resolved a level', () => {
    expect(assuranceHoist(results([[1, { depth: 'minimal' }]]))).toBeNull();
  });
});

describe('the config schema', () => {
  it('derives validator_activity_types as the union across levels', () => {
    const parsed = gateCycleStepConfigSchema.parse({
      producer_activity_type: 'p',
      validators_by_level: { '1': ['a'], '2': ['a', 'b'], '3': ['c'] },
      on_exhausted: 'block',
    });
    expect(parsed.validatorActivityTypes).toEqual(['a', 'b', 'c']);
  });

  it('refuses a gate that declares neither validator list', () => {
    expect(() =>
      gateCycleStepConfigSchema.parse({ producer_activity_type: 'p', on_exhausted: 'block' }),
    ).toThrow();
  });
});
