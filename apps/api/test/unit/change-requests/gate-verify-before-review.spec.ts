import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
import { fixtureValidatorRoles } from '../../_helpers/gate-validator-roles.js';
// Verify once, then review with the results (_plans/pipeline-efficiency.md
// #10). Under `wf.patched('verify-before-review')` a gate that holds both a
// verifier and a reviewer runs the verifier first, and the reviewers only on
// a passed verification. Driven like `shared-steps.spec.ts`: `runGateCycle`
// with scripted activity results and a patch check, no Temporal.

import { describe, expect, it, vi } from 'vitest';

import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type {
  HumanStepResolver,
  PatchCheck,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';

const VERIFY_FIRST = 'verify-before-review';

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // nothing to clear: no person waits in these runs
  },
};

interface Scripted {
  status: 'success' | 'failed' | 'blocked';
  outputData?: Record<string, unknown> | null;
  errorMessage?: string;
}

interface ExecCall {
  activityType: string;
  cycle?: number;
  priorComments?: string[];
}

// Each activity type answers from its own list, one entry per call; the last
// entry repeats. An unscripted type (the producer) succeeds with no output.
// `inFlight` records how many calls were outstanding when each one started —
// 2 means it started beside another.
function scriptedExec(script: Record<string, Scripted[]>) {
  const byType = new Map(Object.entries(script));
  const calls: ExecCall[] = [];
  const startedBeside: Record<string, number> = {};
  let outstanding = 0;
  const exec = vi.fn().mockImplementation(async (input: ExecCall) => {
    const n = calls.filter((c) => c.activityType === input.activityType).length;
    calls.push(input);
    outstanding++;
    startedBeside[input.activityType] = Math.max(
      startedBeside[input.activityType] ?? 0,
      outstanding,
    );
    // Let every call the same workflow task started begin before any ends.
    await new Promise<void>((resolve) => setImmediate(resolve));
    outstanding--;
    const list = byType.get(input.activityType) ?? [{ status: 'success' }];
    const r = list.at(Math.min(n, list.length - 1)) ?? { status: 'success' };
    return {
      activityRecordId: `${input.activityType}-${String(n + 1)}`,
      result: {
        status: r.status,
        outputData: r.outputData ?? null,
        ...(r.errorMessage !== undefined && { errorMessage: r.errorMessage }),
        artifacts: [],
      },
    };
  });
  return {
    exec,
    calls,
    order: () => calls.map((c) => `${c.activityType}@${String(c.cycle ?? '-')}`),
    callsOf: (t: string) => calls.filter((c) => c.activityType === t),
    startedBeside,
  };
}

// The gate's own order puts the reviewer first, as the phase gate's
// `validators_by_level` does — so a verifier running first is the new order,
// not the list's.
function gate(
  validators: [string, ...string[]],
  opts: Partial<{
    maxCycles: number;
    maxCheckFailures: number;
    approvalPolicy: 'all' | 'majority';
    onExhausted: 'pass' | 'block';
  }> = {},
): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  return {
    id: 'gate-vr',
    stepIndex: 2,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'developer',
      validatorActivityTypes: validators,
      validatorRoles: fixtureValidatorRoles(validators, ['remote_verification']),
      maxCycles: opts.maxCycles ?? 3,
      ...(opts.maxCheckFailures === undefined ? {} : { maxCheckFailures: opts.maxCheckFailures }),
      approvalPolicy: opts.approvalPolicy ?? 'all',
      onBlock: 'notify_human',
      onExhausted: opts.onExhausted ?? 'block',
    },
  };
}

function ctx(
  stepResults?: Map<
    number,
    { status: 'success'; activityRecordIds: string[]; outputData: Record<string, unknown> }
  >,
) {
  return {
    correlationId: 'corr-vr',
    changeRequestId: 'cr-vr',
    currentPhaseId: 'phase-1',
    cyclesUsedByStep: new Map<number, number>(),
    ...(stepResults !== undefined && { stepResults }),
  };
}

const FAILING_TEST = '$ npm run test (exit 1)\nFAIL src/payments.test.ts > records a payment';

const VERIFY_FAILED: Scripted = {
  status: 'success',
  outputData: {
    shape: 'system_result',
    summary: 'verification failed',
    decision: 'rejected',
    comments: FAILING_TEST,
  },
};
const VERIFY_PASSED: Scripted = {
  status: 'success',
  outputData: {
    shape: 'system_result',
    summary: 'verification passed',
    decision: 'approved',
    comments: '$ npm run test (exit 0)',
  },
};
const REVIEW_APPROVED: Scripted = {
  status: 'success',
  outputData: { decision: 'approved', payload: { verdict: 'approve', findings: [] } },
};
const REVIEW_REVISE: Scripted = {
  status: 'success',
  outputData: {
    decision: 'rejected',
    comments: '[major] src/payments.ts:12 — the amount is not validated',
    payload: { verdict: 'revise', findings: [{ id: 'f1', severity: 'major' }] },
  },
};

function eventsOf(
  publish: ReturnType<typeof vi.fn>,
): { type: string; data: Record<string, unknown> }[] {
  return publish.mock.calls.map((c) => c[0] as { type: string; data: Record<string, unknown> });
}

describe('runGateCycle — verify before review (patched)', () => {
  it('a failed verification skips the review: the developer revises against the verifier alone', async () => {
    const { exec, order, callsOf } = scriptedExec({
      local_verification: [VERIFY_FAILED, VERIFY_PASSED],
      code_review_l1: [REVIEW_APPROVED],
    });
    const publish = vi.fn().mockResolvedValue(null);
    const patched = vi.fn<PatchCheck>().mockReturnValue(true);

    const out = await runGateCycle(
      ctx(),
      gate(['code_review_l1', 'local_verification']),
      exec,
      publish,
      NO_HUMAN,
      patched,
    );

    expect(out.status).toBe('success');
    // Cycle 1: the verifier alone. Cycle 2: the verifier, then the review.
    expect(order()).toEqual([
      'local_verification@1',
      'developer@2',
      'local_verification@2',
      'code_review_l1@2',
    ]);
    expect(callsOf('developer').at(0)?.priorComments).toEqual([
      `[cycle 1][local_verification] ${FAILING_TEST}`,
    ]);
    expect(patched).toHaveBeenCalledWith(VERIFY_FIRST);
    const iterated = eventsOf(publish).find((e) => e.type === 'cr.gate.cycle.iterated');
    expect(iterated?.data).toMatchObject({
      cycle: 1,
      decisions: ['rejected'],
      validators: ['local_verification'],
      skipped: ['code_review_l1'],
    });
    // G3 has nothing to see: no reviewer ever sat beside the failed check.
    expect(eventsOf(publish).map((e) => e.type)).not.toContain('cr.review.suspected_false_success');
    expect(out.activityRecordIds).toEqual([
      'local_verification-1',
      'developer-1',
      'code_review_l1-1',
      'local_verification-2',
    ]);
  });

  it('a passed verification lets the review run — after it, not beside it', async () => {
    const { exec, order, startedBeside } = scriptedExec({
      local_verification: [VERIFY_PASSED],
      code_review_l1: [REVIEW_REVISE, REVIEW_APPROVED],
    });
    const publish = vi.fn().mockResolvedValue(null);

    const out = await runGateCycle(
      ctx(),
      gate(['code_review_l1', 'local_verification']),
      exec,
      publish,
      NO_HUMAN,
      () => true,
    );

    expect(out.status).toBe('success');
    expect(order()).toEqual([
      'local_verification@1',
      'code_review_l1@1',
      'developer@2',
      'local_verification@2',
      'code_review_l1@2',
    ]);
    expect(startedBeside['code_review_l1']).toBe(1);
    expect(startedBeside['local_verification']).toBe(1);
    // A cycle that ran everything reads exactly as a parallel one did.
    const iterated = eventsOf(publish).find((e) => e.type === 'cr.gate.cycle.iterated');
    expect(iterated?.data).toEqual({
      cycle: 1,
      accumulated: [
        '[cycle 1][code_review_l1] [major] src/payments.ts:12 — the amount is not validated',
      ],
      decisions: ['rejected', 'approved'],
    });
  });

  it('a failed verification is a must-fix: the last cycle blocks even on `pass`, and no review ever ran', async () => {
    const { exec, callsOf } = scriptedExec({ local_verification: [VERIFY_FAILED] });
    const publish = vi.fn().mockResolvedValue(null);

    const out = await runGateCycle(
      ctx(),
      gate(['code_review_l1', 'local_verification'], {
        maxCycles: 2,
        maxCheckFailures: 2,
        onExhausted: 'pass',
      }),
      exec,
      publish,
      NO_HUMAN,
      () => true,
    );

    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toBe(
      'gate checks: 2 / 2 exhausted with must-fix comments outstanding',
    );
    expect(callsOf('code_review_l1')).toHaveLength(0);
    expect(callsOf('developer')).toHaveLength(1);
    const exhausted = eventsOf(publish).find((e) => e.type === 'cr.gate.max_cycles');
    expect(exhausted?.data).toMatchObject({ passed: false, mustFixOutstanding: true });
  });

  it('a verifier with no verdict parks the gate: no review, no revise', async () => {
    const { exec, callsOf } = scriptedExec({
      local_verification: [{ status: 'failed', errorMessage: 'activity timed out' }],
    });
    const publish = vi.fn().mockResolvedValue(null);

    const out = await runGateCycle(
      ctx(),
      gate(['code_review_l1', 'local_verification']),
      exec,
      publish,
      NO_HUMAN,
      () => true,
    );

    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toBe('local_verification produced no verdict: activity timed out');
    expect(callsOf('code_review_l1')).toHaveLength(0);
    expect(callsOf('developer')).toHaveLength(0);
  });

  it('a verification the environment broke parks the gate with its reason, before any review', async () => {
    const { exec, callsOf } = scriptedExec({
      local_verification: [
        {
          status: 'blocked',
          errorMessage: 'npm ci failed on the environment, not the change: E401',
        },
      ],
    });
    const publish = vi.fn().mockResolvedValue(null);

    const out = await runGateCycle(
      ctx(),
      gate(['code_review_l1', 'local_verification']),
      exec,
      publish,
      NO_HUMAN,
      () => true,
    );

    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toContain('E401');
    expect(callsOf('code_review_l1')).toHaveLength(0);
  });

  it('under `majority` the verifiers cannot outvote a review that never ran', async () => {
    const { exec, callsOf } = scriptedExec({
      local_verification: [VERIFY_PASSED],
      remote_verification: [VERIFY_FAILED, VERIFY_PASSED],
      code_review_l1: [REVIEW_APPROVED],
    });
    const publish = vi.fn().mockResolvedValue(null);
    const context = ctx();
    const row = gate(['code_review_l1', 'local_verification', 'remote_verification'], {
      approvalPolicy: 'majority',
    });
    const out = await runGateCycle(context, row, exec, publish, NO_HUMAN, () => true);

    // A non-local check cannot spend a review/local-check budget or spin the author.
    expect(out.status).toBe('blocked');
    expect(callsOf('developer')).toHaveLength(0);
    expect(callsOf('code_review_l1')).toHaveLength(0);
    const resumed = await runGateCycle(context, row, exec, publish, NO_HUMAN, () => true);
    expect(resumed.status).toBe('success');
    expect(callsOf('developer')).toHaveLength(0);
    expect(callsOf('code_review_l1').map((c) => c.cycle)).toEqual([1]);
  });

  it("the real phase gate: each level's reviewer waits for local_verification", async () => {
    const phaseGate = buildDefaultDefinition('phase').steps.find((s) => s.kind === 'gate_cycle');
    if (phaseGate?.kind !== 'gate_cycle') throw new Error('the phase table has no gate');
    for (const level of [1, 2, 3] as const) {
      const { exec, order } = scriptedExec({ local_verification: [VERIFY_FAILED, VERIFY_PASSED] });
      const state = { ...ctx(), inheritedAssurance: { assuranceLevel: level } };
      const out = await runGateCycle(
        state,
        phaseGate,
        exec,
        vi.fn().mockResolvedValue(null),
        NO_HUMAN,
        () => true,
      );
      expect(out.status).toBe('success');
      const reviewer = `code_review_l${String(level)}`;
      expect(order()).toEqual([
        'local_verification@1',
        'developer@2',
        'local_verification@2',
        `${reviewer}@2`,
      ]);
    }
  });
});

describe('runGateCycle — a history recorded before verify-before-review (patch check false)', () => {
  it('runs the reviewer beside the verifier, and both rejections reach the developer', async () => {
    const { exec, order, callsOf, startedBeside } = scriptedExec({
      local_verification: [VERIFY_FAILED, VERIFY_PASSED],
      code_review_l1: [REVIEW_REVISE, REVIEW_APPROVED],
    });
    const publish = vi.fn().mockResolvedValue(null);
    const patched = vi.fn<PatchCheck>().mockReturnValue(false);

    const out = await runGateCycle(
      ctx(),
      gate(['code_review_l1', 'local_verification']),
      exec,
      publish,
      NO_HUMAN,
      patched,
    );

    expect(out.status).toBe('success');
    // The command sequence a pre-marker history recorded: both validators in
    // the gate's order, in one Promise.all.
    expect(order()).toEqual([
      'local_verification@1',
      'code_review_l1@1',
      'developer@2',
      'local_verification@2',
      'code_review_l1@2',
    ]);
    expect(startedBeside['code_review_l1']).toBe(2);
    expect(callsOf('developer').at(0)?.priorComments).toEqual([
      '[cycle 1][code_review_l1] [major] src/payments.ts:12 — the amount is not validated',
      `[cycle 1][local_verification] ${FAILING_TEST}`,
    ]);
    expect(patched).toHaveBeenCalledWith(VERIFY_FIRST);
    const iterated = eventsOf(publish).find((e) => e.type === 'cr.gate.cycle.iterated');
    expect(iterated?.data).not.toHaveProperty('skipped');
  });

  it('G3 still fires on it: a reviewer approving beside a failed verification', async () => {
    const { exec } = scriptedExec({
      local_verification: [VERIFY_FAILED, VERIFY_PASSED],
      code_review_l1: [REVIEW_APPROVED],
    });
    const publish = vi.fn().mockResolvedValue(null);

    await runGateCycle(
      ctx(),
      gate(['code_review_l1', 'local_verification']),
      exec,
      publish,
      NO_HUMAN,
      () => false,
    );

    const g3 = eventsOf(publish).find((e) => e.type === 'cr.review.suspected_false_success');
    expect(g3?.data).toMatchObject({
      cycle: 1,
      approvingReviewers: ['code_review_l1'],
      rejectingVerifiers: ['local_verification'],
    });
  });
});

describe('runGateCycle — a gate without both kinds never asks the patch check', () => {
  it('reviewers only', async () => {
    const { exec, order } = scriptedExec({
      code_review_l1: [REVIEW_REVISE, REVIEW_APPROVED],
    });
    const patched = vi.fn<PatchCheck>().mockReturnValue(true);
    const out = await runGateCycle(
      ctx(),
      gate(['code_review_l1', 'design_review_security']),
      exec,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      patched,
    );
    expect(out.status).toBe('success');
    expect(order().slice(0, 2)).toEqual(['code_review_l1@1', 'design_review_security@1']);
    // Both reviewers are panel-capable, so the panel marker is asked
    // (_plans/review-panels.md 4.2) — this marker never is.
    expect(patched).not.toHaveBeenCalledWith(VERIFY_FIRST);
  });

  it('a verifier only', async () => {
    const { exec } = scriptedExec({ local_verification: [VERIFY_FAILED, VERIFY_PASSED] });
    const patched = vi.fn<PatchCheck>().mockReturnValue(true);
    const out = await runGateCycle(
      ctx(),
      gate(['local_verification']),
      exec,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      patched,
    );
    expect(out.status).toBe('success');
    expect(patched).not.toHaveBeenCalled();
  });
});
