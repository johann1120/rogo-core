// The real v9 workflow takes the latest target branch in before each doer ahead of the build, and
// never before a reviewer: a doer designs on the code as it is now, a reviewer judges the tree its
// doer delivered on. A branch that cannot take it parks the step, and Resume asks again.
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import {
  makeTakeTargetFn,
  type TakeTargetFnInput,
} from '../../src/change-requests/infrastructure/temporal/activities/take-target.js';
import { earlyUpdateRig } from '../_helpers/early-update.js';
import { bundleCr, crInput, delivered, runCr, untilState } from './_human.js';
import { signalV9 } from './_v9.js';

const activity = (id: string, stepIndex: number): WorkflowStepRow => ({
  id,
  stepIndex,
  kind: 'activity',
  activityType: id,
  nextStepIndex: null,
  config: {},
});
const definition: WorkflowDefinitionRow = {
  id: 'take-target-cr',
  name: 'Take target',
  kind: 'cr',
  version: 1,
  scopeLevel: 'global',
  scopeId: null,
  steps: [
    activity('solution_architect', 0),
    activity('design_review_l1', 1),
    activity('release_planner', 2),
  ],
};
const phaseDefinition: WorkflowDefinitionRow = {
  ...definition,
  id: 'take-target-phase',
  kind: 'phase',
  steps: [],
};

// A branch cut at `base` with no code of its own.
function behindRig() {
  const rig = earlyUpdateRig('take-target-sim');
  rig.state.head = 'base';
  rig.state.target = 'base';
  rig.git.changedFiles.mockResolvedValue([]);
  rig.git.mergeBase.mockImplementation((_repo: string, a: string, b: string) =>
    Promise.resolve(a === b ? a : 'base'),
  );
  return rig;
}

describe('taking the target in before a doer (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleCr();
  }, 120_000);

  it('fast-forwards before each doer, never before a reviewer', async () => {
    const rig = behindRig();
    const asked: string[] = [];
    const take = makeTakeTargetFn(rig.deps);
    const run = await runCr(bundle, {
      input: crInput('take-target-sim', definition, phaseDefinition),
      activities: {
        takeTargetFn: (input: TakeTargetFnInput) => {
          asked.push(input.activityType);
          return take(input);
        },
      },
      execute(call) {
        if (call.activityType === 'solution_architect') {
          expect(rig.git.fastForwardWorktree).not.toHaveBeenCalled();
          rig.state.target = 'new-base';
        }
        if (call.activityType === 'design_review_l1') {
          // The reviewer runs on the tree the architect delivered on.
          expect(rig.state.head).toBe('base');
          rig.state.target = 'newer-base';
        }
        if (call.activityType === 'release_planner') {
          expect(rig.state.head).toBe('newer-base');
          expect(rig.cr.baseSha).toBe('newer-base');
        }
        return delivered(call);
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(asked).toEqual(['solution_architect', 'design_review_l1', 'release_planner']);
    expect(rig.git.fastForwardWorktree).toHaveBeenCalledTimes(1);
    expect(rig.git.pushBranch).not.toHaveBeenCalled();
  });

  it('parks a doer whose branch cannot take the target, and Resume asks again', async () => {
    const rig = behindRig();
    rig.state.target = 'new-base';
    rig.state.head = 'own';
    rig.git.mergeBase.mockResolvedValue('base');
    rig.git.mergeIntoWorktree.mockResolvedValueOnce({
      merged: false,
      conflicts: ['src/payment.ts'],
    });
    const run = await runCr(bundle, {
      input: crInput('take-target-sim', definition, phaseDefinition),
      activities: { takeTargetFn: makeTakeTargetFn(rig.deps) },
      execute: (call) => delivered(call),
      async drive(handle, live) {
        const parked = await untilState(
          handle,
          (state) => state.park?.cause.code === 'base_unchecked',
        );
        expect(parked.park).toMatchObject({ kind: 'error', allowedInputs: ['resume', 'redo'] });
        expect(live.calls).toEqual([]);
        expect((await signalV9(handle, 'resume')).accepted).toBe(true);
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(run.calls[0]?.activityType).toBe('solution_architect');
    expect(rig.cr.baseSha).toBe('new-base');
  });
});
