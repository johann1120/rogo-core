import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// Escalation to a person (design-review-convergence 8.5), driven like
// `gate-verify-before-review.spec.ts`: `runGateCycle` on the real plan gate with scripted activity
// results and a patch check, no Temporal. A gate that does not converge goes to a person on its
// `max_cycles`: `on_exhausted: 'block'` parks it, and its `on_block: 'notify_human'` is the person.
// The escalation by thread — a reviewer's `escalate` parking the gate behind
// `wf.patched('review-escalation')` — went with the review threads
// (obligation-list-review-and-scoped-revision 5.4), and the question round before the verdict
// (8.4) with 5.3; nothing in the workflows reads `escalate` or `questions` any more, so neither
// is tested here (Phase 9 of _plans/faster-check-gates.md).

import { describe, expect, it, vi } from 'vitest';

import type {
  StepExecutionResult,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type {
  HumanStepResolver,
  PatchCheck,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';

const PRODUCER = 'release_planner';
const REVIEWER = 'plan_review_l2';

type Json = Record<string, unknown>;

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // nothing to clear: no person waits in these runs
  },
};

interface Scripted {
  status: 'success' | 'failed' | 'blocked' | 'waiting';
  outputData?: Json | null;
}

interface ExecCall {
  activityType: string;
  stepId?: string;
  cycle?: number;
  parameters?: Json;
  priorComments?: string[];
}

// Each activity type answers from its own list, one entry per call; the last entry repeats.
function scriptedExec(script: Record<string, Scripted[]>) {
  const calls: ExecCall[] = [];
  const exec = vi.fn().mockImplementation((input: ExecCall) => {
    const n = calls.filter((c) => c.activityType === input.activityType).length;
    calls.push(input);
    const list = script[input.activityType] ?? [APPROVED];
    const r = list.at(Math.min(n, list.length - 1)) ?? APPROVED;
    return Promise.resolve({
      activityRecordId: `${input.activityType}-${String(n + 1)}`,
      result: {
        status: r.status,
        outputData: r.outputData ?? null,
        artifacts: [],
        ...(r.status === 'waiting' && {
          waiting: { ticketId: 't-1', slot: { activityType: input.activityType } },
        }),
      },
    });
  });
  return {
    exec,
    calls,
    of: (type: string) => calls.filter((c) => c.activityType === type),
  };
}

const APPROVED: Scripted = {
  status: 'success',
  outputData: { decision: 'approved', payload: { verdict: 'approve' } },
};
const REVISE: Scripted = {
  status: 'success',
  outputData: {
    decision: 'rejected',
    comments: 'phase 2 has no rollback step',
    payload: { verdict: 'revise' },
  },
};
const PLAN: Scripted = { status: 'success', outputData: { decision: 'approved', summary: 'plan' } };

// The real plan gate, from the default CR table — or with its validators replaced.
function planGate(
  validators?: [string, ...string[]],
): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  const gate = buildDefaultDefinition('cr').steps.find(
    (s) => s.kind === 'gate_cycle' && s.config.producerActivityType === PRODUCER,
  );
  if (gate?.kind !== 'gate_cycle') throw new Error('the CR table has no plan gate');
  if (validators === undefined) return gate;
  const config = Object.fromEntries(
    Object.entries(gate.config).filter(([key]) => key !== 'validatorsByLevel'),
  ) as typeof gate.config;
  return { ...gate, config: { ...config, validatorActivityTypes: validators } };
}

function ctx() {
  const triage: Json = {
    shape: 'structured',
    contractId: 'design_triage@1',
    payload: {},
    documents: [],
    assuranceLevel: 2,
  };
  return {
    correlationId: 'corr-q',
    changeRequestId: 'cr-q',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
    stepResults: new Map<number, StepExecutionResult>([
      [1, { status: 'success', activityRecordIds: [], outputData: triage }],
    ]),
  };
}

function eventsOf(publish: ReturnType<typeof vi.fn>): { type: string; data: Json }[] {
  return publish.mock.calls.map((c) => c[0] as { type: string; data: Json });
}

function allPatched() {
  return vi.fn<PatchCheck>().mockReturnValue(true);
}

describe('runGateCycle — a gate that does not converge goes to a person (8.5)', () => {
  // A final review frozen before final-review-sends-fixes-to-developer: `cr_reviewer` its own
  // inert producer. Today's step 9 is produced by `developer`; an in-flight CR keeps this row.
  it('gives a review-only gate its configured rounds without author retries or self-independence', async () => {
    const step10 = buildDefaultDefinition('cr').steps.find((step) => step.stepIndex === 10);
    if (step10?.kind !== 'gate_cycle') throw new Error('missing final gate');
    const gate = {
      ...step10,
      config: {
        ...step10.config,
        producerActivityType: 'cr_reviewer',
        retryProducer: false,
        validatorActivityTypes: ['cr_reviewer'] as [string, ...string[]],
        maxCycles: 5,
      },
    };
    const { exec, calls } = scriptedExec({ cr_reviewer: [REVISE, REVISE, APPROVED] });
    const out = await runGateCycle(
      ctx(),
      gate,
      exec,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      allPatched(),
    );
    expect(out.status).toBe('success');
    expect(calls.map((call) => call.cycle)).toEqual([1, 2, 3]);
    expect(calls.every((call) => !('independence' in call))).toBe(true);
  });

  it('on its max_cycles: the plan gate blocks on exhaustion, and its block notifies a person', async () => {
    const gate = planGate();
    expect(gate.config).toMatchObject({
      maxCycles: 5,
      onExhausted: 'block',
      onBlock: 'notify_human',
    });
    const { exec, of } = scriptedExec({ [REVIEWER]: [REVISE], [PRODUCER]: [PLAN] });
    const publish = vi.fn().mockResolvedValue(null);

    const out = await runGateCycle(ctx(), gate, exec, publish, NO_HUMAN, allPatched());

    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toMatch(/^gate review: 5 \/ 5 exhausted/);
    expect(of(REVIEWER)).toHaveLength(5);
    expect(of(PRODUCER)).toHaveLength(4);
    const exhausted = eventsOf(publish).find((e) => e.type === 'cr.gate.max_cycles');
    expect(exhausted?.data).toMatchObject({ producer: PRODUCER, passed: false });
  });
});
