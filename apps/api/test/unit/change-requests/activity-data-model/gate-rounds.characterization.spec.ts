import { runGateWithAccounting as runGateCycle } from '../../../_helpers/gate-accounting.js';
// Suite: unit (vitest project `default`, no Docker).
// CHARACTERIZATION for _plans/activity-data-model.md, step 0.2 — pins TODAY's behaviour, which the
// run · step · round model must keep. Change an expectation only on purpose, naming the phase
// that changes it.
//
// A gate's send-back, through `runGateCycle` (the workflow's own gate loop) on scripted activity
// results, no Temporal, as gate-redo-resume-baseline.spec.ts drives it:
//
//   - a send-back opens cycle 2 under the SAME workflow step id: the producer's revise turn and
//     every validator after it are dispatched with `stepId` = the gate's id and `cycle: 2`;
//   - the gate's producer, its validators (a check and a reviewer) share that one cycle: nothing in
//     what the workflow tells an activity tells them apart but the activity type;
//   - the step key each record gets is `<stepId>--<activityType>/cycle-<n>` (`runStepId` +
//     `stepKey`, the executor's own composition, activity-executor.ts ~567), so one workflow step
//     is split into one key per activity per cycle (plan D2);
//   - the documents a cycle writes live under `steps/<that key>/`, so cycle 2's folder is a new
//     path beside cycle 1's (layout.ts `stepKey`, `stepDirRel`).
//
// Held elsewhere and part of this characterization: test/unit/change-requests/shared-steps.spec.ts
// ("rejects on cycle 1, approves on cycle 2 (producer re-runs)") and
// test/unit/change-requests/gate-redo-resume-baseline.spec.ts (the revise turn's cycle).

import { describe, expect, it, vi } from 'vitest';

import { runStepId } from '../../../../src/agent-execution/core/assignments/panel-run.js';
import { stepDirRel, stepKey } from '../../../../src/change-requests/core/deliverables/layout.js';
import type { ExecuteActivityInput } from '../../../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../../../src/change-requests/core/domain/workflow.js';
import type {
  HumanStepResolver,
  PatchCheck,
} from '../../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';

type Json = Record<string, unknown>;

const PATCHED: PatchCheck = () => true;
const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // no person waits in these runs
  },
};

const GATE_ID = 'default-cr-9';

// A gate with a producer, a check and a reviewer — the final review's shape (developer, then
// local_verification, then cr_reviewer), on synthetic types so no contract reads the outputs.
function gate(): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  return {
    id: GATE_ID,
    stepIndex: 9,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: ['checker', 'reviewer'],
      maxCycles: 4,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}

function ctx() {
  return {
    correlationId: 'corr-adm',
    changeRequestId: 'cr-adm',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
  };
}

interface Seen {
  activityType: string;
  stepId: string | undefined;
  cycle: number | undefined;
}

// The reviewer rejects its first round and approves its second; everything else succeeds.
function sendBackOnce() {
  const seen: Seen[] = [];
  const inputs: { activityType: string; stepId?: string; cycle?: number }[] = [];
  let reviews = 0;
  const exec = vi.fn((input: { activityType: string; stepId?: string; cycle?: number }) => {
    seen.push({ activityType: input.activityType, stepId: input.stepId, cycle: input.cycle });
    inputs.push(input);
    let outputData: Json | null = null;
    if (input.activityType === 'reviewer') {
      reviews++;
      outputData =
        reviews === 1
          ? { decision: 'rejected', comments: 'the rollback order is not stated' }
          : { decision: 'approved' };
    }
    if (input.activityType === 'checker') outputData = { decision: 'approved' };
    return Promise.resolve({
      activityRecordId: `${input.activityType}-${String(seen.length)}`,
      result: { status: 'success' as const, outputData, artifacts: [] },
    });
  });
  return { exec, seen, inputs };
}

describe('characterization (activity-data-model 0.2): a gate send-back', () => {
  it('opens cycle 2 under the same step id; producer, check and reviewer share each cycle', async () => {
    const run = sendBackOnce();
    const out = await runGateCycle(
      ctx(),
      gate(),
      run.exec as never,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      PATCHED,
    );

    expect(out.status).toBe('success');
    expect(run.seen).toEqual([
      // cycle 1: the validators, against the delivery the step before the gate made
      { activityType: 'checker', stepId: GATE_ID, cycle: 1 },
      { activityType: 'reviewer', stepId: GATE_ID, cycle: 1 },
      // the send-back: the producer's revise turn opens cycle 2, then the validators again
      { activityType: 'producer', stepId: GATE_ID, cycle: 2 },
      { activityType: 'checker', stepId: GATE_ID, cycle: 2 },
      { activityType: 'reviewer', stepId: GATE_ID, cycle: 2 },
    ]);
    // Every call in a cycle carries the same step id and cycle: only the activity type differs.
    for (const cycle of [1, 2]) {
      const calls = run.seen.filter((s) => s.cycle === cycle);
      expect(new Set(calls.map((c) => c.stepId))).toEqual(new Set([GATE_ID]));
    }
  });

  it('each dispatch gets its own step key, `<stepId>--<activityType>/cycle-<n>`', async () => {
    const run = sendBackOnce();
    await runGateCycle(
      ctx(),
      gate(),
      run.exec as never,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      PATCHED,
    );

    // The executor's own composition (activity-executor.ts: `buildStepKey(runStepId(...), cycle)`).
    const keys: string[] = [];
    for (const input of run.inputs) {
      const stepId = await runStepId(input as unknown as ExecuteActivityInput, 'unused-record-id');
      keys.push(stepKey(stepId, input.cycle ?? 1));
    }
    expect(keys).toEqual([
      `${GATE_ID}--checker/cycle-1`,
      `${GATE_ID}--reviewer/cycle-1`,
      `${GATE_ID}--producer/cycle-2`,
      `${GATE_ID}--checker/cycle-2`,
      `${GATE_ID}--reviewer/cycle-2`,
    ]);
    // One workflow step, five keys: the step's id is only their common prefix (plan D2).
    expect(keys.every((key) => key.startsWith(`${GATE_ID}--`))).toBe(true);
    expect(new Set(keys).size).toBe(5);
  });

  it("cycle 2's documents land in a new folder beside cycle 1's: the path carries the cycle", () => {
    const one = stepDirRel(12, 'add-health', stepKey(`${GATE_ID}--reviewer`, 1));
    const two = stepDirRel(12, 'add-health', stepKey(`${GATE_ID}--reviewer`, 2));
    expect(one).toBe(`_rogo/change-requests/CR-12-add-health/steps/${GATE_ID}--reviewer/cycle-1`);
    expect(two).toBe(`_rogo/change-requests/CR-12-add-health/steps/${GATE_ID}--reviewer/cycle-2`);
  });
});
