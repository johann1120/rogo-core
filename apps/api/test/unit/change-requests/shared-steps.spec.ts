import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// Unit tests for the workflow shared step helpers. The helpers don't touch
// Temporal — they take supplied activity-function callbacks — so they can
// be driven directly with mock functions.

import { describe, expect, it, vi } from 'vitest';
import type {
  StepExecutionResult,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type {
  HumanStepResolver,
  PatchCheck,
  VerdictResult,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import {
  inferVerdict,
  plannerOutput,
  runActivity,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { RedoRequested } from '../../../src/change-requests/infrastructure/temporal/workflows/workflow-state.js';
import type { EventLogRow } from '../../../src/shared/core/domain/event-log.js';
import { problemOf } from '../../../src/shared/core/domain/problem.js';
import { definitionsBeforeTestDetermination } from '../../_helpers/before-test-determination.js';
import { materializeCrFixture } from '../../_helpers/projected-cr-fixture.js';

function activityStep(stepIndex: number, activityType: string): WorkflowStepRow {
  return {
    id: `step-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'activity',
    activityType,
    config: {},
  };
}

function gateCycleStep(
  stepIndex: number,
  opts: Partial<{
    maxCycles: number;
    approvalPolicy: 'all' | 'majority';
  }> = {},
): WorkflowStepRow {
  return {
    id: `step-${String(stepIndex)}`,
    stepIndex,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: ['validator_l1'],
      maxCycles: opts.maxCycles ?? 3,
      approvalPolicy: opts.approvalPolicy ?? 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}

describe('inferVerdict', () => {
  it('success without decision → approved', () => {
    expect(inferVerdict({ status: 'success', outputData: null })).toBe('approved');
  });
  it("success + decision='approved' → approved", () => {
    expect(inferVerdict({ status: 'success', outputData: { decision: 'approved' } })).toBe(
      'approved',
    );
  });
  it("success + decision='rejected' → rejected", () => {
    expect(inferVerdict({ status: 'success', outputData: { decision: 'rejected' } })).toBe(
      'rejected',
    );
  });
  // review-gate-robustness Phase 1: a step that did not succeed said nothing.
  it('failed → no_verdict', () => {
    expect(inferVerdict({ status: 'failed', outputData: null })).toBe('no_verdict');
  });
  it('blocked → no_verdict', () => {
    expect(inferVerdict({ status: 'blocked', outputData: null })).toBe('no_verdict');
  });
});

describe('runActivity', () => {
  const ctx = { correlationId: 'corr-1', changeRequestId: 'cr-1', currentPhaseId: null };
  const step = activityStep(0, 'solution_architect');

  it('happy path returns one activityRecordId', async () => {
    const exec = vi.fn().mockResolvedValue({
      activityRecordId: 'ar-1',
      result: { status: 'success', outputData: { ok: true }, artifacts: [] },
    });
    const out = await runActivity(ctx, step as never, exec, NO_HUMAN);
    expect(out.status).toBe('success');
    expect(out.activityRecordIds).toEqual(['ar-1']);
    expect(out.outputData).toEqual({ ok: true });
  });

  it('executor throws → returns failed without re-throwing', async () => {
    const exec = vi.fn().mockRejectedValue(new Error('boom'));
    const out = await runActivity(ctx, step as never, exec, NO_HUMAN);
    expect(out.status).toBe('failed');
    expect(out.activityRecordIds).toEqual([]);
    expect(out.errorMessage).toBe('boom');
  });
});

function delivered(recordId: string) {
  return {
    activityRecordId: recordId,
    result: { status: 'success', outputData: { ok: true }, artifacts: [] },
  };
}

// A resolver that answers every ask at once, keeping what it was asked to wait for.
function answering(): HumanStepResolver & { asked: [string, string][] } {
  const asked: [string, string][] = [];
  return {
    asked,
    awaitVerdict: () => Promise.reject(new Error('no verdict here')),
    clearVerdicts: () => {
      // no verdicts in these runs
    },
    awaitAnswer: (stepKey: string, askId: string) => {
      asked.push([stepKey, askId]);
      return Promise.resolve();
    },
  };
}

// 05-asking-the-person: a run that asked the person comes back `waiting` with its ask; the step
// waits for the answer to THAT ask on its step key, then runs the activity again with `answerTo`.
describe('runActivity — a run that asks the person', () => {
  const ctx = { correlationId: 'corr-1', changeRequestId: 'cr-1', currentPhaseId: null };
  const step = activityStep(0, 'solution_architect');
  const KEY = 'step-0--solution_architect/cycle-1';

  function asking(recordId: string, askId: string) {
    return {
      activityRecordId: recordId,
      result: {
        status: 'waiting',
        waiting: {
          ticketId: `t-${askId}`,
          slot: {
            changeRequestId: 'cr-1',
            phaseId: null,
            activityType: 'solution_architect',
            stepKey: KEY,
          },
          ask: { askId },
        },
        outputData: null,
        artifacts: [],
      },
    };
  }
  it('waits for the answer, then runs again with answerTo; the step names both records', async () => {
    const exec = vi
      .fn()
      .mockResolvedValueOnce(asking('ar-1', 'ask-1'))
      .mockResolvedValueOnce(delivered('ar-2'));
    const human = answering();
    const out = await runActivity(ctx, step as never, exec, human);
    expect(human.asked).toEqual([[KEY, 'ask-1']]);
    expect(exec.mock.calls.map(([input]) => (input as { answerTo?: string }).answerTo)).toEqual([
      undefined,
      'ask-1',
    ]);
    // The re-run keeps its step id.
    expect((exec.mock.calls[1]?.[0] as { stepId?: string }).stepId).toBe('step-0');
    expect(out.status).toBe('success');
    expect(out.activityRecordIds).toEqual(['ar-1', 'ar-2']);
  });

  it('two asks in a row: each waited for, each re-run carries its own', async () => {
    const exec = vi
      .fn()
      .mockResolvedValueOnce(asking('ar-1', 'ask-1'))
      .mockResolvedValueOnce(asking('ar-2', 'ask-2'))
      .mockResolvedValueOnce(delivered('ar-3'));
    const human = answering();
    const out = await runActivity(ctx, step as never, exec, human);
    expect(human.asked).toEqual([
      [KEY, 'ask-1'],
      [KEY, 'ask-2'],
    ]);
    expect(out.activityRecordIds).toEqual(['ar-1', 'ar-2', 'ar-3']);
  });

  it('a redo in the wait unwinds out of the step', async () => {
    const exec = vi.fn().mockResolvedValueOnce(asking('ar-1', 'ask-1'));
    const human = { ...answering(), awaitAnswer: () => Promise.reject(new RedoRequested()) };
    await expect(runActivity(ctx, step as never, exec, human)).rejects.toBeInstanceOf(
      RedoRequested,
    );
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('a resolver that cannot wait for an answer fails the step, never re-runs it', async () => {
    const exec = vi.fn().mockResolvedValueOnce(asking('ar-1', 'ask-1'));
    const out = await runActivity(ctx, step as never, exec, NO_HUMAN);
    expect(out.status).toBe('failed');
    expect(out.errorMessage).toMatch(/asked the person where it cannot wait/);
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('a verdict wait is unchanged: a waiting result with no ask awaits the verdict slot', async () => {
    const exec = vi.fn().mockResolvedValueOnce({
      activityRecordId: 'ar-1',
      result: {
        status: 'waiting',
        waiting: {
          ticketId: 't-1',
          slot: {
            changeRequestId: 'cr-1',
            phaseId: null,
            activityType: 'solution_architect',
            stepKey: KEY,
          },
        },
        outputData: null,
        artifacts: [],
      },
    });
    const human = {
      ...answering(),
      awaitVerdict: vi
        .fn()
        .mockResolvedValue({ status: 'success', outputData: { decision: 'approved' } }),
    };
    const out = await runActivity(ctx, step as never, exec, human);
    expect(human.awaitVerdict).toHaveBeenCalledWith('solution_architect', 't-1');
    expect(human.asked).toEqual([]);
    expect(out.activityRecordIds).toEqual(['ar-1']);
  });
});

describe('runGateCycle', () => {
  const ctx = {
    correlationId: 'corr-1',
    changeRequestId: 'cr-1',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
  };

  it('approves on cycle 1', async () => {
    const exec = vi.fn().mockResolvedValue({
      activityRecordId: 'ar-validator-1',
      result: { status: 'success', outputData: null, artifacts: [] },
    });
    const publish = vi.fn().mockResolvedValue(null);
    const out = await runGateCycle(
      ctx,
      gateCycleStep(3) as never,
      exec,
      publish,
      NO_HUMAN,
      PATCHED,
    );
    expect(out.status).toBe('success');
    expect(out.activityRecordIds).toEqual(['ar-validator-1']);
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('rejects on cycle 1, approves on cycle 2 (producer re-runs)', async () => {
    let validatorCall = 0;
    let producerCall = 0;
    const exec = vi.fn().mockImplementation((input: { activityType: string }) => {
      if (input.activityType === 'validator_l1') {
        validatorCall++;
        const decision = validatorCall === 1 ? 'rejected' : 'approved';
        return Promise.resolve({
          activityRecordId: `validator-${String(validatorCall)}`,
          result: {
            status: 'success',
            outputData: { decision, comments: 'fix it' },
            artifacts: [],
          },
        });
      }
      producerCall++;
      return Promise.resolve({
        activityRecordId: `producer-${String(producerCall)}`,
        result: { status: 'success', outputData: null, artifacts: [] },
      });
    });
    const publish = vi.fn().mockResolvedValue(null);
    const out = await runGateCycle(
      ctx,
      gateCycleStep(3) as never,
      exec,
      publish,
      NO_HUMAN,
      PATCHED,
    );
    expect(out.status).toBe('success');
    expect(producerCall).toBe(1); // producer re-run once
    expect(validatorCall).toBe(2);
    expect(publish).toHaveBeenCalled();
  });
});

// Phase 9b — two human validators on one gate. Each awaits its OWN slot, so
// resolving one never re-requests the other; the gate converges in a single
// pass with no loop (the bug the rewrite fixed). The notify activity still
// runs per validator (exec), but the verdict comes from the resolver.
function twoValidatorGate(maxCycles = 1): WorkflowStepRow {
  return {
    id: 'gate-2h',
    stepIndex: 4,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: ['reviewer_a', 'reviewer_b'],
      maxCycles,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}

// A history recorded after the no-verdict change. The runs above this block
// have no no-verdict cycle, so the check is never even asked.
const PATCHED: PatchCheck = () => true;

// No person is expected in these runs: a wait would be a bug.
const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // nothing to clear: no person waits in these runs
  },
};

const APPROVE: VerdictResult = { status: 'success', outputData: { decision: 'approved' } };
const REJECT: VerdictResult = {
  status: 'success',
  outputData: { decision: 'rejected', comments: 'no' },
};

// Stub resolver: the given activity types are human and return their fixed
// verdict immediately (no wf.condition); records clearVerdicts calls.
function stubHumanResolver(verdicts: Record<string, VerdictResult>): {
  resolver: HumanStepResolver;
  cleared: string[];
} {
  const cleared: string[] = [];
  const resolver: HumanStepResolver = {
    awaitVerdict: (activityType) => {
      // eslint-disable-next-line security/detect-object-injection -- test-local map keyed by the validator's activity type
      const v = verdicts[activityType];
      if (!v) throw new Error(`no stubbed verdict for ${activityType}`);
      return Promise.resolve(v);
    },
    clearVerdicts: (types) => {
      cleared.push(...types);
    },
  };
  return { resolver, cleared };
}

// A notify-activity stub: the human agent announced the task and came back
// `waiting` on its slot (Phase 10) — the workflow awaits that slot's verdict.
const notify = () =>
  vi.fn().mockImplementation((input: { activityType: string; phaseId?: string }) =>
    Promise.resolve({
      activityRecordId: 'ar',
      result: {
        status: 'waiting',
        waiting: {
          ticketId: `ticket-${input.activityType}`,
          slot: {
            changeRequestId: 'cr',
            phaseId: input.phaseId ?? null,
            activityType: input.activityType,
            stepKey: 'gate/cycle-1',
          },
        },
        outputData: { shape: 'human_task', ticketId: `ticket-${input.activityType}` },
        artifacts: [],
      },
    }),
  );

describe('runGateCycle — two human validators (Phase 9b convergence)', () => {
  const ctx = {
    correlationId: 'corr-1',
    changeRequestId: 'cr-1',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
  };

  it('both humans approve → gate success in one pass (no loop)', async () => {
    const exec = notify();
    const publish = vi.fn().mockResolvedValue(null);
    const { resolver } = stubHumanResolver({ reviewer_a: APPROVE, reviewer_b: APPROVE });

    const out = await runGateCycle(
      ctx,
      twoValidatorGate() as never,
      exec,
      publish,
      resolver,
      PATCHED,
    );

    expect(out.status).toBe('success');
    expect(exec).toHaveBeenCalledTimes(2); // one notify per validator, single cycle
  });

  it('one human rejects → gate blocked at maxCycles:1 (no merge)', async () => {
    const exec = notify();
    const publish = vi.fn().mockResolvedValue(null);
    const { resolver } = stubHumanResolver({ reviewer_a: APPROVE, reviewer_b: REJECT });

    const out = await runGateCycle(
      ctx,
      twoValidatorGate(1) as never,
      exec,
      publish,
      resolver,
      PATCHED,
    );

    expect(out.status).toBe('blocked');
  });

  it('on a multi-cycle reject, clears both validators before the producer revises', async () => {
    const exec = notify();
    const publish = vi.fn().mockResolvedValue(null);
    const { resolver, cleared } = stubHumanResolver({ reviewer_a: APPROVE, reviewer_b: REJECT });

    await runGateCycle(ctx, twoValidatorGate(2) as never, exec, publish, resolver, PATCHED);

    // Verdicts for BOTH validators are dropped before the producer re-runs, so
    // the next cycle re-requests every reviewer against the revised work.
    expect(cleared).toEqual(expect.arrayContaining(['reviewer_a', 'reviewer_b']));
  });
});

// review-gate-robustness Phase 1 — a validator whose step did not succeed (it
// failed, timed out, never submitted, or its person abandoned it) produced NO
// VERDICT, and that is not a rejection. One test per row of the plan's rules
// table, all with the patch check answering `true`; the last block pins
// today's sequence for a history recorded before the change (check `false`).

interface Scripted {
  status: 'success' | 'failed';
  outputData?: Record<string, unknown> | null;
  errorMessage?: string;
}
interface ExecCall {
  activityType: string;
  cycle?: number;
  priorComments?: string[];
  parameters?: Record<string, unknown>;
}

// Each activity type answers from its own list, one entry per call; the last
// entry repeats. An unscripted type (the producer) succeeds with no output.
function scriptedExec(script: Record<string, Scripted[]>) {
  const byType = new Map(Object.entries(script));
  const calls: ExecCall[] = [];
  const exec = vi.fn().mockImplementation((input: ExecCall) => {
    const n = calls.filter((c) => c.activityType === input.activityType).length;
    calls.push(input);
    const list = byType.get(input.activityType) ?? [{ status: 'success' }];
    const r = list.at(Math.min(n, list.length - 1)) ?? { status: 'success' };
    return Promise.resolve({
      activityRecordId: `${input.activityType}-${String(n + 1)}`,
      result: {
        status: r.status,
        outputData: r.outputData ?? null,
        ...(r.errorMessage !== undefined && { errorMessage: r.errorMessage }),
        artifacts: [],
      },
    });
  });
  return { exec, calls, callsOf: (t: string) => calls.filter((c) => c.activityType === t) };
}

function gate(
  validators: [string, ...string[]],
  opts: Partial<{
    maxCycles: number;
    approvalPolicy: 'all' | 'majority';
    onExhausted: 'pass' | 'block';
  }> = {},
): WorkflowStepRow {
  return {
    id: 'gate-nv',
    stepIndex: 5,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: validators,
      maxCycles: opts.maxCycles ?? 3,
      approvalPolicy: opts.approvalPolicy ?? 'all',
      onBlock: 'notify_human',
      onExhausted: opts.onExhausted ?? 'block',
    },
  };
}

const APPROVED: Scripted = { status: 'success', outputData: { decision: 'approved' } };
const NO_SUBMIT: Scripted = {
  status: 'failed',
  errorMessage: 'reviewer_b finished without calling submit_code_review',
};
const TIMED_OUT: Scripted = { status: 'failed', errorMessage: 'activity cancelled' };
const rejectedWith = (comments: string): Scripted => ({
  status: 'success',
  outputData: { decision: 'rejected', comments },
});

function gateCtx(
  stepResults?: Map<
    number,
    { status: 'success'; activityRecordIds: string[]; outputData: Record<string, unknown> }
  >,
) {
  return {
    correlationId: 'corr-nv',
    changeRequestId: 'cr-nv',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
    ...(stepResults !== undefined && { stepResults }),
  };
}

function eventTypes(publish: ReturnType<typeof vi.fn>): string[] {
  return publish.mock.calls.map((c) => (c[0] as { type: string }).type);
}

describe('runGateCycle — a missing verdict is not a rejection (patch check true)', () => {
  const patched = vi.fn<PatchCheck>().mockReturnValue(true);

  it('a cycle with no no-verdict never asks the patch check', async () => {
    const { exec } = scriptedExec({ reviewer_a: [rejectedWith('fix X'), APPROVED] });
    const publish = vi.fn().mockResolvedValue(null);
    const check = vi.fn<PatchCheck>().mockReturnValue(true);
    const out = await runGateCycle(
      gateCtx(),
      gate(['reviewer_a']) as never,
      exec,
      publish,
      NO_HUMAN,
      check,
    );
    expect(out.status).toBe('success');
    expect(check).not.toHaveBeenCalled();
  });

  it('a majority approval beside a no-verdict still approves', async () => {
    const { exec, callsOf } = scriptedExec({
      reviewer_a: [APPROVED],
      reviewer_b: [APPROVED],
      reviewer_c: [NO_SUBMIT],
    });
    const publish = vi.fn().mockResolvedValue(null);
    const out = await runGateCycle(
      gateCtx(),
      gate(['reviewer_a', 'reviewer_b', 'reviewer_c'], { approvalPolicy: 'majority' }) as never,
      exec,
      publish,
      NO_HUMAN,
      patched,
    );
    expect(out.status).toBe('success');
    expect(callsOf('producer')).toHaveLength(0);
  });

  it('a no-verdict alone parks: no cycle spent, the producer does not run', async () => {
    const { exec, callsOf } = scriptedExec({ reviewer_b: [NO_SUBMIT, APPROVED] });
    const publish = vi.fn().mockResolvedValue(null);
    const out = await runGateCycle(
      gateCtx(),
      gate(['reviewer_b']) as never,
      exec,
      publish,
      NO_HUMAN,
      patched,
    );
    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toBe(
      'reviewer_b produced no verdict: reviewer_b finished without calling submit_code_review',
    );
    expect(callsOf('producer')).toHaveLength(0);
    expect(callsOf('reviewer_b')).toHaveLength(1);
    expect(eventTypes(publish)).not.toContain('cr.gate.cycle.iterated');
    expect(patched).toHaveBeenCalledWith('gate-no-verdict');
  });

  it('three approvals and one no-verdict park (prod CR-1, design gate cycle 1)', async () => {
    const { exec, callsOf } = scriptedExec({
      reviewer_a: [APPROVED],
      reviewer_b: [NO_SUBMIT],
      reviewer_c: [APPROVED],
      reviewer_d: [APPROVED],
    });
    const publish = vi.fn().mockResolvedValue(null);
    const out = await runGateCycle(
      gateCtx(),
      gate(['reviewer_a', 'reviewer_b', 'reviewer_c', 'reviewer_d']) as never,
      exec,
      publish,
      NO_HUMAN,
      patched,
    );
    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toContain('reviewer_b produced no verdict');
    expect(callsOf('producer')).toHaveLength(0);
  });

  it('several no-verdicts are named together, joined with "; "', async () => {
    const { exec } = scriptedExec({ reviewer_a: [TIMED_OUT], reviewer_b: [NO_SUBMIT] });
    const publish = vi.fn().mockResolvedValue(null);
    const out = await runGateCycle(
      gateCtx(),
      gate(['reviewer_a', 'reviewer_b']) as never,
      exec,
      publish,
      NO_HUMAN,
      patched,
    );
    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toBe(
      'reviewer_a produced no verdict: activity cancelled; ' +
        'reviewer_b produced no verdict: reviewer_b finished without calling submit_code_review',
    );
  });

  it('a no-verdict beside a real rejection: the producer gets only the real comments, every validator re-runs', async () => {
    const { exec, callsOf } = scriptedExec({
      reviewer_a: [rejectedWith('fix X'), APPROVED],
      reviewer_b: [NO_SUBMIT, APPROVED],
    });
    const publish = vi.fn().mockResolvedValue(null);
    const out = await runGateCycle(
      gateCtx(),
      gate(['reviewer_a', 'reviewer_b']) as never,
      exec,
      publish,
      NO_HUMAN,
      patched,
    );
    expect(out.status).toBe('success');
    expect(callsOf('producer')).toHaveLength(1);
    expect(callsOf('producer').at(0)?.priorComments).toEqual(['[cycle 1][reviewer_a] fix X']);
    expect(callsOf('reviewer_a')).toHaveLength(2);
    expect(callsOf('reviewer_b')).toHaveLength(2);
  });

  it('a no-verdict beside a real rejection on the last cycle parks, naming both', async () => {
    const { exec, callsOf } = scriptedExec({
      reviewer_a: [rejectedWith('fix X')],
      reviewer_b: [TIMED_OUT],
    });
    const publish = vi.fn().mockResolvedValue(null);
    const out = await runGateCycle(
      gateCtx(),
      gate(['reviewer_a', 'reviewer_b'], { maxCycles: 2 }) as never,
      exec,
      publish,
      NO_HUMAN,
      patched,
    );
    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toContain('reviewer_b produced no verdict: activity cancelled');
    expect(out.errorMessage).toContain('must-fix');
    expect(callsOf('producer')).toHaveLength(1);
  });

  it('pass-on-exhaustion never passes a last cycle that holds a no-verdict', async () => {
    // A rejection that is NOT a must-fix — the only kind `pass` waves through.
    const advisory: Scripted = {
      status: 'success',
      outputData: { decision: 'rejected', comments: 'nit', payload: { verdict: 'comment' } },
    };
    const { exec } = scriptedExec({ reviewer_a: [advisory], reviewer_b: [NO_SUBMIT] });
    const publish = vi.fn().mockResolvedValue(null);
    const out = await runGateCycle(
      gateCtx(),
      gate(['reviewer_a', 'reviewer_b'], { maxCycles: 1, onExhausted: 'pass' }) as never,
      exec,
      publish,
      NO_HUMAN,
      patched,
    );
    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toContain('reviewer_b produced no verdict');
  });

  it('L3: no refuter runs — a rejection with findings beside a no-verdict parks the gate when its cycles run out', async () => {
    const withFinding: Scripted = {
      status: 'success',
      outputData: {
        decision: 'rejected',
        comments: 'f1',
        payload: { verdict: 'revise', findings: [{ id: 'f1', severity: 'blocking' }] },
      },
    };
    const { exec, calls } = scriptedExec({
      reviewer_a: [withFinding],
      reviewer_b: [NO_SUBMIT],
    });
    const publish = vi.fn().mockResolvedValue(null);
    // A one-way door upstream raises the gate to L3, the level that once had a killer stage.
    const l3 = new Map([
      [0, { status: 'success' as const, activityRecordIds: [], outputData: { oneWayDoor: true } }],
    ]);
    const out = await runGateCycle(
      gateCtx(l3),
      gate(['reviewer_a', 'reviewer_b']) as never,
      exec,
      publish,
      NO_HUMAN,
      patched,
    );
    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toContain('reviewer_b produced no verdict');
    expect(calls.map((c) => c.activityType)).not.toContain('refutation');
    expect(eventTypes(publish)).not.toContain('cr.gate.findings_refuted');
  });

  it('a rejection with no comment text reads "rejected without comments"', async () => {
    const { exec, callsOf } = scriptedExec({
      reviewer_a: [{ status: 'success', outputData: { decision: 'rejected' } }, APPROVED],
    });
    const publish = vi.fn().mockResolvedValue(null);
    await runGateCycle(gateCtx(), gate(['reviewer_a']) as never, exec, publish, NO_HUMAN, patched);
    expect(callsOf('producer').at(0)?.priorComments).toEqual([
      '[cycle 1][reviewer_a] rejected without comments',
    ]);
  });
});

describe('runGateCycle — a history recorded before the change (patch check false)', () => {
  it("a no-verdict is today's rejection: the producer revises, cycle 2 asks again", async () => {
    const { exec, calls, callsOf } = scriptedExec({ reviewer_b: [NO_SUBMIT, APPROVED] });
    const publish = vi.fn().mockResolvedValue(null);
    const check = vi.fn<PatchCheck>().mockReturnValue(false);
    const out = await runGateCycle(
      gateCtx(),
      gate(['reviewer_b']) as never,
      exec,
      publish,
      NO_HUMAN,
      check,
    );
    expect(out.status).toBe('success');
    // The command sequence a pre-change history recorded: validator, producer
    // revise, validator — and the cycle-iterated event between them.
    expect(calls.map((c) => c.activityType)).toEqual(['reviewer_b', 'producer', 'reviewer_b']);
    expect(callsOf('producer').at(0)?.priorComments).toHaveLength(1);
    expect(callsOf('producer').at(0)?.priorComments?.at(0)).toMatch(/^\[cycle 1\]\[reviewer_b\]/);
    expect(eventTypes(publish)).toEqual(['cr.gate.cycle.iterated']);
    const iterated = publish.mock.calls.at(0)?.[0] as { data: { decisions: string[] } };
    expect(iterated.data.decisions).toEqual(['rejected']);
  });
});

// The final review (step 8: a one-cycle gate, cr_reviewer both producer and
// validator) when its validator's activity throws before the agent runs — as
// the executor does when a redo could not be prepared, and as a merge conflict
// with the target branch will (_plans/merge-conflict-with-main.md 0.1). The
// executor marks the record failed and rethrows; the activity is not retried
// (`maximumAttempts: 1`), so the gate sees a thrown call. Pinned as it is today.
const FINAL_REVIEW: Extract<WorkflowStepRow, { kind: 'gate_cycle' }> = {
  id: 'step-8',
  stepIndex: 8,
  nextStepIndex: null,
  kind: 'gate_cycle',
  activityType: null,
  config: {
    producerActivityType: 'cr_reviewer',
    validatorActivityTypes: ['cr_reviewer'],
    maxCycles: 1,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
    onExhausted: 'block',
  },
};
const REFUSAL = 'Merge conflict with develop in src/picker.ts';

const parkedAt = (ms: number): Date => new Date(Date.UTC(2026, 9, 8, 9, 0, 0, ms));

function parkRow(eventType: string, ms: number, eventData: Record<string, unknown>): EventLogRow {
  return {
    id: `ev-${eventType}-${String(ms)}`,
    eventType: eventType as EventLogRow['eventType'],
    changeRequestId: 'cr-final',
    correlationId: 'corr-final',
    occurredAt: parkedAt(ms),
    entityType: 'change_request',
    entityId: 'cr-final',
    eventData,
    createdAt: parkedAt(ms),
  };
}

// What the CR workflow publishes when it parks this result (`handleStep` → `park`).
function parkEvents(errorMessage: string | undefined, gateEvents: string[]): EventLogRow[] {
  return [
    ...gateEvents.map((type, i) => parkRow(type, i, { producer: 'cr_reviewer', passed: false })),
    parkRow('cr.state.changed', 10, { toStatus: 'blocked' }),
    parkRow('cr.blocked', 11, {
      stepIndex: 8,
      activityType: null,
      blockKind: 'error',
      reason: errorMessage ?? null,
      gate: { phaseId: null, producer: 'cr_reviewer' },
    }),
  ];
}

// cr_reviewer throws until `refusing` is cleared, then approves.
function refusingReviewer() {
  const state = { refusing: true };
  const calls: ExecCall[] = [];
  const exec = vi.fn().mockImplementation((input: ExecCall) => {
    calls.push(input);
    if (state.refusing) return Promise.reject(new Error(REFUSAL));
    return Promise.resolve({
      activityRecordId: `cr_reviewer-${String(calls.length)}`,
      result: { status: 'success', outputData: { decision: 'approved' }, artifacts: [] },
    });
  });
  return { exec, calls, state };
}

describe('runGateCycle — the final review’s validator refuses before its agent runs', () => {
  it('parks as a missing verdict: no cycle spent, no exhaustion, the reason named', async () => {
    const { exec, calls } = refusingReviewer();
    const publish = vi.fn().mockResolvedValue(null);
    const out = await runGateCycle(gateCtx(), FINAL_REVIEW, exec, publish, NO_HUMAN, PATCHED);

    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toBe(`cr_reviewer produced no verdict: ${REFUSAL}`);
    // A thrown call carries no record id to the gate: the failed record the
    // executor wrote is not among the step's ids.
    expect(out.activityRecordIds).toEqual([]);
    // One call: the validator. The producer's revise turn never runs.
    expect(calls.map((c) => [c.activityType, c.cycle])).toEqual([['cr_reviewer', 1]]);
    // No `cr.gate.max_cycles` and no iteration: nothing was reviewed.
    expect(eventTypes(publish)).toEqual([]);
  });

  it('the park it becomes is overridable and names no rejecting review', async () => {
    const { exec } = refusingReviewer();
    const publish = vi.fn().mockResolvedValue(null);
    const out = await runGateCycle(gateCtx(), FINAL_REVIEW, exec, publish, NO_HUMAN, PATCHED);

    const problem = problemOf({
      view: materializeCrFixture({
        crId: 'cr-final',
        status: 'blocked',
        events: parkEvents(out.errorMessage, eventTypes(publish)),
        definition: {
          cr: { ...buildDefaultDefinition('cr'), steps: [FINAL_REVIEW] },
          phase: { ...buildDefaultDefinition('phase'), steps: [] },
        },
      }).view,
      records: [],
      baseConflict: null,
    });
    expect(problem).toMatchObject({
      kind: 'blocked',
      reason: `cr_reviewer produced no verdict: ${REFUSAL}`,
      stepIndex: 8,
      // A no-verdict park takes an override (_plans/next-actions.md 4.1): the park's policy says so.
      overridable: true,
      reviews: [],
      conflict: null,
    });
  });

  it('Resume runs the gate again from cycle 1', async () => {
    const { exec, calls, state } = refusingReviewer();
    const publish = vi.fn().mockResolvedValue(null);
    const ctx = gateCtx();
    const first = await runGateCycle(ctx, FINAL_REVIEW, exec, publish, NO_HUMAN, PATCHED);
    expect(first.status).toBe('blocked');

    // Resume re-dispatches the step (`handleStep` returns `retry`).
    state.refusing = false;
    const second = await runGateCycle(ctx, FINAL_REVIEW, exec, publish, NO_HUMAN, PATCHED);

    expect(second.status).toBe('success');
    expect(calls.map((c) => [c.activityType, c.cycle])).toEqual([
      ['cr_reviewer', 1],
      ['cr_reviewer', 1],
    ]);
    expect(eventTypes(publish)).toEqual([]);
  });
});

// mvp-rework 07 (design split): the detailed design (4) and its gate (5) sit below the planner, so
// the highest non-gate result the phases step reads is still the planner's. mvp-rework 08: on the
// final table the planner is at 6 and the plan gate at 7; a CR frozen on 07's table still runs the
// planning triage at 6 and the planner at 7. test-determination 3.3: the test decision at 6, the
// planner at 7 and the plan gate at 8 on today's table.
describe('plannerOutput over the default table', () => {
  const steps = buildDefaultDefinition('cr').steps;

  function results(
    over: readonly WorkflowStepRow[],
    through: number,
    empty: readonly number[] = [],
  ): Map<number, StepExecutionResult> {
    const out = new Map<number, StepExecutionResult>();
    for (const step of over) {
      if (step.stepIndex > through) break;
      out.set(step.stepIndex, {
        status: 'success',
        activityRecordIds: [],
        outputData: empty.includes(step.stepIndex)
          ? null
          : {
              from: step.kind === 'activity' ? step.activityType : `gate ${String(step.stepIndex)}`,
            },
      });
    }
    return out;
  }

  it("returns the planner's output from results 1–8, today's table", () => {
    expect(steps.find((s) => s.stepIndex === 6)?.activityType).toBe('test_determination');
    expect(steps.find((s) => s.stepIndex === 7)?.activityType).toBe('release_planner');
    expect(steps.find((s) => s.stepIndex === 9)?.kind).toBe('child_workflow');
    expect(plannerOutput(results(steps, 8), steps)).toEqual({ from: 'release_planner' });
  });

  it("falls to the test decision's, then the detailed design's, when the planner left nothing, skipping the gates", () => {
    expect(plannerOutput(results(steps, 8, [7]), steps)).toEqual({ from: 'test_determination' });
    expect(plannerOutput(results(steps, 8, [7, 6]), steps)).toEqual({ from: 'detailed_design' });
  });

  // 07's table, as a CR that froze it before 08 runs it: the planning triage at 6, the planner at
  // 7, the plan gate at 8.
  const frozen = definitionsBeforeTestDetermination().cr;
  const before08: WorkflowStepRow[] = [
    ...frozen.filter((step) => step.stepIndex < 6),
    {
      stepIndex: 6,
      kind: 'activity',
      activityType: 'planning_triage',
      config: {},
    } as WorkflowStepRow,
    ...frozen
      .filter((step) => step.stepIndex >= 6)
      .map((step) => ({ ...step, stepIndex: step.stepIndex + 1 })),
  ];

  it("returns the planner's output from results 1–8 on 07's table", () => {
    expect(plannerOutput(results(before08, 8), before08)).toEqual({ from: 'release_planner' });
    expect(plannerOutput(results(before08, 8, [7]), before08)).toEqual({
      from: 'planning_triage',
    });
  });
});
