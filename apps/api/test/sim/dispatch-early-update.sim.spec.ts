// The real v9 workflow takes in overlapping landed code before the next phase starts, never
// midway through a phase. A conflict parks on its canonical CR-store id and Resume rechecks it.
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  WorkflowDefinitionRow,
  WorkflowStepRow,
} from '../../src/change-requests/core/domain/workflow.js';
import { projectionStatus } from '../../src/change-requests/core/state/view.js';
import {
  type EarlyUpdateFnInput,
  makeEarlyUpdateFn,
} from '../../src/change-requests/infrastructure/temporal/activities/early-update.js';
import { problemOf } from '../../src/shared/core/domain/problem.js';
import { earlyUpdateRig } from '../_helpers/early-update.js';
import { bundleCr, crInput, delivered, runCr, untilState } from './_human.js';
import { readV9Evidence, signalV9, v9Snapshot } from './_v9.js';

const activity = (id: string, stepIndex: number): WorkflowStepRow => ({
  id,
  stepIndex,
  kind: 'activity',
  activityType: id,
  nextStepIndex: null,
  config: {},
});
const definition: WorkflowDefinitionRow = {
  id: 'early-update-cr',
  name: 'Early update',
  kind: 'cr',
  version: 1,
  scopeLevel: 'global',
  scopeId: null,
  steps: [
    activity('release_planner', 0),
    {
      id: 'implementation',
      stepIndex: 1,
      kind: 'child_workflow',
      activityType: null,
      nextStepIndex: null,
      config: { workflowKind: 'phase', statusOnEntry: 'implementation' },
    },
    activity('cr_reviewer', 2),
  ],
};
const phaseDefinition: WorkflowDefinitionRow = {
  ...definition,
  id: 'early-update-phase',
  kind: 'phase',
  steps: [activity('developer', 0), activity('phase_closer', 1)],
};
const phaseRows = [1, 2].map((number) => ({
  id: `phase-${String(number)}`,
  changeRequestId: 'early-update-sim',
  phaseNumber: number,
  phaseName: `Phase ${String(number)}`,
  description: null,
  status: 'pending' as const,
  commitSha: null,
}));

describe('Dispatcher early update at a phase boundary (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleCr();
  }, 120_000);

  it('a change landed during phase one is merged once before phase two, with no mid-phase merge', async () => {
    const rig = earlyUpdateRig('early-update-sim');
    rig.state.target = 'base';
    const checked: string[] = [];
    const update = makeEarlyUpdateFn(rig.deps);
    const run = await runCr(bundle, {
      input: crInput('early-update-sim', definition, phaseDefinition),
      activities: {
        synthesizePhasesFn: () => Promise.resolve(phaseRows),
        earlyUpdateFn: (input: EarlyUpdateFnInput) => {
          checked.push(input.phaseId);
          return update(input);
        },
      },
      execute(call) {
        if (call.phaseId === 'phase-1') {
          expect(rig.git.mergeIntoWorktree).not.toHaveBeenCalled();
          if (call.activityType === 'developer') rig.state.target = 'new-base';
        }
        if (call.phaseId === 'phase-2') {
          expect(rig.cr.baseSha).toBe('new-base');
          expect(rig.git.mergeIntoWorktree).toHaveBeenCalledTimes(1);
        }
        return delivered(call);
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(checked).toEqual(['phase-1', 'phase-2', 'phase-2']);
    expect(rig.git.pushBranch).toHaveBeenCalledTimes(1);
    expect((await rig.store.read(rig.cr.id))?.view.branchHead).toMatchObject({
      headSha: 'merged-new-base',
      baseSha: 'new-base',
    });
  });

  it('a conflict holds the next phase on its canonical id, then a resolved merge resumes without discarding code', async () => {
    const rig = earlyUpdateRig('early-update-sim');
    rig.state.target = 'base';
    const input = crInput('early-update-sim', definition, phaseDefinition);
    const run = await runCr(bundle, {
      input,
      activities: {
        synthesizePhasesFn: () => Promise.resolve(phaseRows),
        earlyUpdateFn: makeEarlyUpdateFn(rig.deps),
      },
      execute(call) {
        if (call.phaseId === 'phase-1' && call.activityType === 'developer') {
          rig.state.target = 'new-base';
          rig.state.conflicted = true;
        }
        return delivered(call);
      },
      async drive(handle, live) {
        const parked = await untilState(
          handle,
          (state) => state.park?.cause.code === 'base_conflict',
        );
        const conflict = await rig.conflicts.current(rig.cr.id);
        expect(parked.position.phaseId).toBe('phase-2');
        expect(parked.park).toMatchObject({
          kind: 'error',
          allowedInputs: ['resume', 'redo'],
          sourceRef: { kind: 'base_conflict', id: conflict?.id },
        });
        expect(live.calls.some((call) => call.phaseId === 'phase-2')).toBe(false);
        expect(rig.state.head).toBe('ours');
        expect(rig.git.mergeIntoWorktree).not.toHaveBeenCalled();
        const reasonRef = parked.park?.reasonRef;
        if (reasonRef === undefined || reasonRef === null)
          throw new Error('No boundary-park reason');
        const view = projectionStatus(
          {
            state: v9Snapshot(live.env.nativeConnection, parked),
            generation: parked.generation,
            seq: parked.seq,
            updatedAt: new Date().toISOString(),
          },
          { cr: input.definition, phase: input.phaseDefinition },
          { reason: readV9Evidence(live.env.nativeConnection, reasonRef.id) },
        );
        expect(problemOf({ view, records: [], baseConflict: conflict })).toMatchObject({
          kind: 'blocked',
          activityRecordId: null,
          conflict: { id: conflict?.id },
          overridable: false,
        });
        // The existing merge-resolution service has merged the target after the person's choices.
        rig.state.conflicted = false;
        rig.state.integrated.add('new-base');
        rig.state.head = 'person-merge';
        expect((await signalV9(handle, 'resume')).accepted).toBe(true);
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(run.calls.some((call) => call.phaseId === 'phase-2')).toBe(true);
    expect(rig.state.head).toBe('person-merge');
    expect(rig.cr.baseSha).toBe('new-base');
    expect(rig.git.mergeIntoWorktree).not.toHaveBeenCalled();
  });

  it('takes in work landed during the final phase before final review', async () => {
    const rig = earlyUpdateRig('early-update-sim');
    rig.state.target = 'base';
    const run = await runCr(bundle, {
      input: crInput('early-update-sim', definition, phaseDefinition),
      activities: {
        synthesizePhasesFn: () => Promise.resolve(phaseRows),
        earlyUpdateFn: makeEarlyUpdateFn(rig.deps),
      },
      execute(call) {
        if (call.phaseId === 'phase-2') {
          expect(rig.git.mergeIntoWorktree).not.toHaveBeenCalled();
          rig.state.target = 'last-base';
        }
        if (call.activityType === 'cr_reviewer') {
          expect(rig.cr.baseSha).toBe('last-base');
          expect(rig.git.mergeIntoWorktree).toHaveBeenCalledTimes(1);
        }
        return delivered(call);
      },
    });
    expect(run.error).toBeNull();
    expect(run.result?.finalStatus).toBe('completed');
    expect(rig.git.mergeIntoWorktree).toHaveBeenCalledTimes(1);
  });
});
