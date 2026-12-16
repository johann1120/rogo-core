import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// The gate-exhaustion baseline (_plans/obligation-list-review-and-scoped-revision.md, step 0.1).
// Taken before any of the plan's changes, so each later phase can tell the diffs it meant from the
// ones it did not: a phase lists its intended diffs (0.3), and any other change here is a bug.
// Change an expectation only on purpose, with the reason written in the phase that does it.
//
// What a gate does when it runs out of cycles without an approval (`finishExhaustedGate`), driven
// through `runGateCycle` with scripted activity results, no Temporal:
//
//   (a) `block`: the step parks, its reason naming the cycle count and — when the round that spent
//       the last cycle raised one — the outstanding must-fix; `cr.gate.max_cycles` says so
//   (b) `pass`: the step succeeds with `{ gateExhausted, accumulated }` unless that last round
//       raised a must-fix; only the LAST round's must-fix counts
//   (c) what a must-fix is (`hasMustFix`): a prose rejection always; a structured one only when
//       its verdict, read under `payload` or a person's `structuredVerdict`, is `revise`
//
// Held elsewhere and part of this baseline: test/unit/change-requests/shared-steps.spec.ts ("exhausts
// max_cycles", "pass-on-exhaustion never passes a last cycle that holds a no-verdict"),
// gate-depth-overrides.spec.ts (the L1 discount and the depth overrides' budgets) and
// gate-verify-before-review.spec.ts (a failed verification is a must-fix).

import { describe, expect, it, vi } from 'vitest';

import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import type {
  HumanStepResolver,
  PatchCheck,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';

type Json = Record<string, unknown>;

// Every marker on, as a CR started today runs the gate.
const PATCHED: PatchCheck = () => true;

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // nothing to clear: no person waits in these runs
  },
};

interface ExecCall {
  activityType: string;
  stepId?: string;
  cycle?: number;
  priorComments?: string[];
}

// The validator answers from its list, one entry per call; the last entry repeats. The producer
// succeeds with no output.
function scriptedExec(validatorOutputs: Json[]) {
  const calls: ExecCall[] = [];
  const exec = vi.fn().mockImplementation((input: ExecCall) => {
    const n = calls.filter((c) => c.activityType === input.activityType).length;
    // A copy: the gate keeps appending to the list it handed the producer.
    calls.push(structuredClone(input));
    const outputData =
      input.activityType === 'reviewer'
        ? (validatorOutputs.at(Math.min(n, validatorOutputs.length - 1)) ?? null)
        : null;
    return Promise.resolve({
      activityRecordId: `${input.activityType}-${String(n + 1)}`,
      result: { status: 'success', outputData, artifacts: [] },
    });
  });
  return { exec, calls };
}

function gate(
  maxCycles: number,
  onExhausted: 'pass' | 'block',
): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  return {
    id: 'gate-ex',
    stepIndex: 3,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: ['reviewer'],
      maxCycles,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted,
    },
  };
}

function ctx() {
  return {
    correlationId: 'corr-ex',
    changeRequestId: 'cr-ex',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
  };
}

async function exhaust(maxCycles: number, onExhausted: 'pass' | 'block', outputs: Json[]) {
  const { exec, calls } = scriptedExec(outputs);
  const events: { type: string; data: Json }[] = [];
  const publish = vi.fn().mockImplementation((e: { type: string; data: Json }) => {
    // A copy, as the event log stores it: the gate keeps appending to `accumulated`.
    events.push(structuredClone({ type: e.type, data: e.data }));
    return Promise.resolve();
  });
  const result = await runGateCycle(
    ctx(),
    gate(maxCycles, onExhausted),
    exec,
    publish,
    NO_HUMAN,
    PATCHED,
  );
  return {
    result,
    events,
    calls: calls.map((c) => ({
      activityType: c.activityType,
      cycle: c.cycle,
      ...(c.priorComments !== undefined && { priorComments: c.priorComments }),
    })),
  };
}

// A prose rejection: no structured verdict at all.
const PROSE_REJECT: Json = { decision: 'rejected', comments: 'the rollback order is not stated' };
// A structured review that sends back with `revise` (design, plan and code reviews alike).
const REVISE: Json = {
  decision: 'rejected',
  comments: 'revise: the retry writes twice',
  payload: { verdict: 'revise' },
};
// A person's route: the verdict under `structuredVerdict`, not `payload`.
const HUMAN_REVISE: Json = {
  decision: 'rejected',
  comments: 'a person sent it back',
  structuredVerdict: { verdict: 'revise' },
};
// Structured rejections whose verdict is not `revise`.
const PLAN_DEFER: Json = {
  decision: 'rejected',
  comments: 'defer: waits on the billing migration',
  payload: { verdict: 'defer' },
};
const CODE_SPLIT: Json = {
  decision: 'rejected',
  comments: 'split_required: the batch is too large',
  payload: { verdict: 'split_required' },
};
const FINAL_REJECT: Json = {
  decision: 'rejected',
  comments: 'the change breaks the export',
  payload: { decision: 'rejected', issues: [{ severity: 'blocker' }] },
};
const HUMAN_CONDITIONS: Json = {
  decision: 'rejected',
  comments: 'a person rejected with conditions',
  structuredVerdict: { verdict: 'approve_with_conditions' },
};

describe('(a) on_exhausted: block', () => {
  it('a must-fix every round: two rounds, one revise between them, then the park', async () => {
    const out = await exhaust(2, 'block', [PROSE_REJECT]);
    expect(out.result).toEqual({
      parkOutcome: { kind: 'review_verdict', reason: 'exhausted' },
      status: 'blocked',
      activityRecordIds: ['reviewer-1', 'producer-1', 'reviewer-2'],
      outputData: null,
      errorMessage: 'gate review: 2 / 2 exhausted with must-fix comments outstanding',
    });
    // The producer revises between the rounds, never after the last one, handed every line so
    // far; each round's reviewer runs under its own cycle.
    expect(out.calls).toEqual([
      { activityType: 'reviewer', cycle: 1 },
      {
        activityType: 'producer',
        cycle: 2,
        priorComments: ['[cycle 1][reviewer] the rollback order is not stated'],
      },
      { activityType: 'reviewer', cycle: 2 },
    ]);
    expect(out.events).toMatchObject([
      {
        type: 'cr.gate.cycle.iterated',
        data: {
          cycle: 1,
          accumulated: ['[cycle 1][reviewer] the rollback order is not stated'],
          decisions: ['rejected'],
        },
      },
      {
        type: 'cr.gate.cycle.iterated',
        data: {
          cycle: 2,
          accumulated: [
            '[cycle 1][reviewer] the rollback order is not stated',
            '[cycle 2][reviewer] the rollback order is not stated',
          ],
          decisions: ['rejected'],
        },
      },
      {
        type: 'cr.gate.max_cycles',
        data: {
          producer: 'producer',
          validators: ['reviewer'],
          accumulated: [
            '[cycle 1][reviewer] the rollback order is not stated',
            '[cycle 2][reviewer] the rollback order is not stated',
          ],
          passed: false,
          mustFixOutstanding: true,
        },
      },
    ]);
  });

  it('a last round with no must-fix still parks, its reason naming only the cycle count', async () => {
    const out = await exhaust(2, 'block', [PLAN_DEFER]);
    expect(out.result).toEqual({
      parkOutcome: { kind: 'review_verdict', reason: 'exhausted' },
      status: 'blocked',
      activityRecordIds: ['reviewer-1', 'producer-1', 'reviewer-2'],
      outputData: null,
      errorMessage: 'gate review: 2 / 2 exhausted',
    });
    expect(out.events.at(-1)).toMatchObject({
      type: 'cr.gate.max_cycles',
      data: {
        producer: 'producer',
        validators: ['reviewer'],
        accumulated: [
          '[cycle 1][reviewer] defer: waits on the billing migration',
          '[cycle 2][reviewer] defer: waits on the billing migration',
        ],
        passed: false,
        mustFixOutstanding: false,
      },
    });
  });

  it('a one-cycle gate parks on its first rejection: no revise turn ever runs', async () => {
    const out = await exhaust(1, 'block', [REVISE]);
    expect(out.result).toEqual({
      parkOutcome: { kind: 'review_verdict', reason: 'exhausted' },
      status: 'blocked',
      activityRecordIds: ['reviewer-1'],
      outputData: null,
      errorMessage: 'gate review: 1 / 1 exhausted with must-fix comments outstanding',
    });
    expect(out.calls).toEqual([{ activityType: 'reviewer', cycle: 1 }]);
    expect(out.events.map((e) => e.type)).toEqual(['cr.gate.cycle.iterated', 'cr.gate.max_cycles']);
  });
});

describe('(b) on_exhausted: pass', () => {
  it('a last round with no must-fix passes: success, the gate exhausted and its lines carried', async () => {
    const out = await exhaust(2, 'pass', [CODE_SPLIT]);
    expect(out.result).toEqual({
      status: 'success',
      activityRecordIds: ['reviewer-1', 'producer-1', 'reviewer-2'],
      outputData: {
        gateExhausted: true,
        accumulated: [
          '[cycle 1][reviewer] split_required: the batch is too large',
          '[cycle 2][reviewer] split_required: the batch is too large',
        ],
      },
    });
    expect(out.events.at(-1)).toMatchObject({
      type: 'cr.gate.max_cycles',
      data: {
        producer: 'producer',
        validators: ['reviewer'],
        accumulated: [
          '[cycle 1][reviewer] split_required: the batch is too large',
          '[cycle 2][reviewer] split_required: the batch is too large',
        ],
        passed: true,
        mustFixOutstanding: false,
      },
    });
  });

  it('a must-fix in the last round vetoes the pass', async () => {
    const out = await exhaust(2, 'pass', [CODE_SPLIT, REVISE]);
    expect(out.result).toEqual({
      parkOutcome: { kind: 'review_verdict', reason: 'exhausted' },
      status: 'blocked',
      activityRecordIds: ['reviewer-1', 'producer-1', 'reviewer-2'],
      outputData: null,
      errorMessage: 'gate review: 2 / 2 exhausted with must-fix comments outstanding',
    });
    expect(out.events.at(-1)?.data).toMatchObject({ passed: false, mustFixOutstanding: true });
  });

  it('a must-fix in an earlier round only: the last round decides, and it passes', async () => {
    const out = await exhaust(2, 'pass', [REVISE, CODE_SPLIT]);
    expect(out.result).toEqual({
      status: 'success',
      activityRecordIds: ['reviewer-1', 'producer-1', 'reviewer-2'],
      outputData: {
        gateExhausted: true,
        accumulated: [
          '[cycle 1][reviewer] revise: the retry writes twice',
          '[cycle 2][reviewer] split_required: the batch is too large',
        ],
      },
    });
    expect(out.events.at(-1)?.data).toMatchObject({ passed: true, mustFixOutstanding: false });
  });

  it('an approval in a later round ends the gate before exhaustion: no max_cycles', async () => {
    const out = await exhaust(2, 'pass', [REVISE, { decision: 'approved' }]);
    expect(out.result).toEqual({
      status: 'success',
      activityRecordIds: ['reviewer-1', 'producer-1', 'reviewer-2'],
      outputData: null,
    });
    expect(out.events.map((e) => e.type)).toEqual(['cr.gate.cycle.iterated']);
  });
});

describe('(c) what counts as a must-fix on the last round of a pass gate', () => {
  const CASES: { name: string; output: Json; mustFix: boolean }[] = [
    { name: 'a prose rejection', output: PROSE_REJECT, mustFix: true },
    { name: 'a structured `revise` under payload', output: REVISE, mustFix: true },
    { name: "a person's `revise` under structuredVerdict", output: HUMAN_REVISE, mustFix: true },
    { name: 'a plan review `defer`', output: PLAN_DEFER, mustFix: false },
    { name: 'a stored code review `split_required`', output: CODE_SPLIT, mustFix: false },
    { name: 'a final review payload with no `verdict` key', output: FINAL_REJECT, mustFix: false },
    {
      name: "a person's rejection whose structuredVerdict is not `revise`",
      output: HUMAN_CONDITIONS,
      mustFix: false,
    },
  ];

  for (const c of CASES) {
    it(`${c.name}: ${c.mustFix ? 'parks' : 'passes'}`, async () => {
      const out = await exhaust(1, 'pass', [c.output]);
      expect(out.result.status).toBe(c.mustFix ? 'blocked' : 'success');
      expect(out.events.at(-1)).toMatchObject({
        type: 'cr.gate.max_cycles',
        data: {
          producer: 'producer',
          validators: ['reviewer'],
          accumulated: [`[cycle 1][reviewer] ${String(c.output['comments'])}`],
          passed: !c.mustFix,
          mustFixOutstanding: c.mustFix,
        },
      });
    });
  }
});
