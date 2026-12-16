import {
  grantFixtureBudget,
  runGateWithAccounting as runGateCycle,
} from '../../_helpers/gate-accounting.js';
// The gate redo/resume baseline (_plans/obligation-list-review-and-scoped-revision.md, step 0.1).
// Taken before any of the plan's changes, so each later phase can tell the diffs it meant from the
// ones it did not: a phase lists its intended diffs (0.3), and any other change here is a bug.
// Change an expectation only on purpose, with the reason written in the phase that does it.
//
// A single-agent gate (no panel), driven through `runGateCycle` with scripted activity results
// and a stub human resolver, no Temporal:
//
//   (a) a redo, a spent session cap or a cancel that ends a wait — the reviewer's, or the
//       producer's revise turn — leaves the step untouched: `runGateCycle` rethrows that very
//       error, for the step loop to handle; any other error in the revise turn is a failed step
//   (b) Resume re-dispatches the gate (`handleStep` → `retry`): it runs again from cycle 1 on the
//       same state, its first reviewer handed no comments, and the first revise turn handed only
//       the lines of the run it is in — nothing of the run that parked
//
// Held elsewhere and part of this baseline: gate-activity-panel.spec.ts (a redo or a cap beside a
// panel, a redo pending before a consolidator), test/unit/change-requests/shared-steps.spec.ts ("Resume
// runs the gate again from cycle 1" after a no-verdict park), the redo-*.spec.ts unit specs
// (target, preview, instructions, executor), test/integration/prepare-redo.int.spec.ts, and the
// e2e specs redo-while-parked, redo-race, redo-a-design, redo-after-phase and
// gate-no-verdict-human (abandon → park → resume).

import { CancelledFailure } from '@temporalio/common';
import { describe, expect, it, vi } from 'vitest';

import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import type {
  HumanStepResolver,
  PatchCheck,
  VerdictResult,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';

import {
  RedoRequested,
  SessionCapped,
} from '../../../src/change-requests/infrastructure/temporal/workflows/workflow-state.js';

type Json = Record<string, unknown>;

// Every marker on, as a CR started today runs the gate.
const PATCHED: PatchCheck = () => true;

interface ExecCall {
  activityType: string;
  stepId?: string;
  cycle?: number;
  priorComments?: string[];
}

// What one call of an activity type does: an agent's output, a person's ticket (`waiting`, the
// verdict then comes from the resolver), or a throw from the activity itself.
type Scripted =
  | { kind: 'agent'; status?: 'success' | 'blocked'; outputData: Json | null; error?: string }
  | { kind: 'person' }
  | { kind: 'throws'; error: Error };

const REJECT = (comments: string): Scripted => ({
  kind: 'agent',
  outputData: { decision: 'rejected', comments },
});
const APPROVE: Scripted = { kind: 'agent', outputData: { decision: 'approved' } };
const PRODUCED: Scripted = { kind: 'agent', outputData: { shape: 'structured', payload: {} } };

// Each activity type answers from its own list, one entry per call; the last entry repeats.
function scriptedExec(script: Record<string, Scripted[]>, prefix = '') {
  const byType = new Map(Object.entries(script));
  const calls: ExecCall[] = [];
  const exec = vi.fn().mockImplementation((input: ExecCall) => {
    const n = calls.filter((c) => c.activityType === input.activityType).length;
    // A copy: the gate keeps appending to the list it handed the producer.
    calls.push(structuredClone(input));
    const list = byType.get(input.activityType) ?? [PRODUCED];
    const step = list.at(Math.min(n, list.length - 1)) ?? PRODUCED;
    const activityRecordId = `${prefix}${input.activityType}-${String(n + 1)}`;
    if (step.kind === 'throws') return Promise.reject(step.error);
    if (step.kind === 'person') {
      return Promise.resolve({
        activityRecordId,
        result: {
          status: 'waiting',
          waiting: {
            ticketId: `ticket-${activityRecordId}`,
            slot: {
              changeRequestId: 'cr-rr',
              phaseId: null,
              activityType: input.activityType,
              stepKey: `gate-rr/cycle-${String(input.cycle ?? 0)}`,
            },
          },
          outputData: { shape: 'human_task', ticketId: `ticket-${activityRecordId}` },
          artifacts: [],
        },
      });
    }
    return Promise.resolve({
      activityRecordId,
      result: {
        status: step.status ?? 'success',
        outputData: step.outputData,
        ...(step.error !== undefined && { errorMessage: step.error }),
        artifacts: [],
      },
    });
  });
  return {
    exec,
    calls,
    // Who ran, where, and what it was handed.
    seen: () =>
      calls.map((c) => ({
        activityType: c.activityType,
        stepId: c.stepId,
        cycle: c.cycle,
        ...(c.priorComments !== undefined && { priorComments: c.priorComments }),
      })),
  };
}

// A person's wait per activity type: a verdict, or the error that ends the wait.
function human(waits: Record<string, VerdictResult | Error>) {
  const byType = new Map(Object.entries(waits));
  const cleared: string[][] = [];
  const resolver: HumanStepResolver = {
    awaitVerdict: (activityType) => {
      const wait = byType.get(activityType);
      if (wait === undefined) return Promise.reject(new Error(`no wait for ${activityType}`));
      return wait instanceof Error ? Promise.reject(wait) : Promise.resolve(wait);
    },
    clearVerdicts: (types) => {
      cleared.push([...types]);
    },
  };
  return { resolver, cleared };
}

function gate(maxCycles = 3): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  return {
    id: 'gate-rr',
    stepIndex: 2,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: ['reviewer'],
      maxCycles,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}

function ctx() {
  return {
    correlationId: 'corr-rr',
    changeRequestId: 'cr-rr',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
  };
}

function publisher() {
  const types: string[] = [];
  const publish = vi.fn().mockImplementation((e: { type: string }) => {
    types.push(e.type);
    return Promise.resolve();
  });
  return { publish, types };
}

const UNWINDING: [string, () => Error][] = [
  ['a redo', () => new RedoRequested()],
  [
    'a spent session cap',
    () =>
      new SessionCapped(
        { reason: 'budget', activityType: 'reviewer', phaseId: null, stepKey: null },
        'budget',
      ),
  ],
  ['a cancel', () => new CancelledFailure('workflow cancelled')],
];

describe('(a) an unwinding error ends a wait: the gate rethrows it untouched', () => {
  it.each(
    UNWINDING,
  )("%s in the reviewer's wait: no revise turn, nothing published, nothing cleared", async (_, make) => {
    const thrown = make();
    const run = scriptedExec({ reviewer: [{ kind: 'person' }] });
    const person = human({ reviewer: thrown });
    const events = publisher();
    const gateRun = runGateCycle(ctx(), gate(), run.exec, events.publish, person.resolver, PATCHED);
    await expect(gateRun).rejects.toBe(thrown);
    expect(run.seen()).toEqual([{ activityType: 'reviewer', stepId: 'gate-rr', cycle: 1 }]);
    expect(events.types).toEqual([]);
    expect(person.cleared).toEqual([]);
  });

  it.each(
    UNWINDING,
  )("%s in the producer's revise-turn wait: rethrown after cycle 1's iteration and one clear", async (_, make) => {
    const thrown = make();
    const run = scriptedExec({
      reviewer: [REJECT('the rollback order is not stated')],
      producer: [{ kind: 'person' }],
    });
    const person = human({ producer: thrown });
    const events = publisher();
    const gateRun = runGateCycle(ctx(), gate(), run.exec, events.publish, person.resolver, PATCHED);
    await expect(gateRun).rejects.toBe(thrown);
    expect(run.seen()).toEqual([
      { activityType: 'reviewer', stepId: 'gate-rr', cycle: 1 },
      {
        activityType: 'producer',
        stepId: 'gate-rr',
        cycle: 2,
        priorComments: ['[cycle 1][reviewer] the rollback order is not stated'],
      },
    ]);
    expect(events.types).toEqual(['cr.gate.cycle.iterated']);
    expect(person.cleared).toEqual([['reviewer']]);
  });

  it('any other error in the revise turn is a failed step, carrying its message', async () => {
    const run = scriptedExec({
      reviewer: [REJECT('the rollback order is not stated')],
      producer: [{ kind: 'throws', error: new Error('the worktree is gone') }],
    });
    const events = publisher();
    const out = await runGateCycle(
      ctx(),
      gate(),
      run.exec,
      events.publish,
      human({}).resolver,
      PATCHED,
    );
    // A thrown call carries no record id: only the reviewer's is the step's.
    expect(out).toEqual({
      parkOutcome: { kind: 'failure', reason: 'crash' },
      status: 'failed',
      activityRecordIds: ['reviewer-1'],
      outputData: null,
      errorMessage: 'the worktree is gone',
      // failure-logging-and-diagnosis 2.2: the failed call's kind rides beside its unchanged text.
      failure: { type: 'Error', failureKind: 'unknown', activityType: 'producer' },
    });
  });

  it('a blocked revise turn blocks the step, its record kept', async () => {
    const run = scriptedExec({
      reviewer: [REJECT('the rollback order is not stated')],
      producer: [{ kind: 'agent', status: 'blocked', outputData: null, error: 'no submit' }],
    });
    const events = publisher();
    const out = await runGateCycle(
      ctx(),
      gate(),
      run.exec,
      events.publish,
      human({}).resolver,
      PATCHED,
    );
    expect(out).toEqual({
      parkOutcome: { kind: 'failure', reason: 'unknown' },
      status: 'blocked',
      activityRecordIds: ['reviewer-1', 'producer-1'],
      failedRecordIds: ['producer-1'],
      outputData: null,
      errorMessage: 'no submit',
    });
  });
});

describe('(b) Resume preserves canonical gate progress', () => {
  it('requires a grant at exhaustion, then revises the retained rejection before new reviews', async () => {
    const state = ctx();
    const first = scriptedExec({ reviewer: [REJECT('run 1: the retry writes twice')] });
    const parked = await runGateCycle(
      state,
      gate(2),
      first.exec,
      publisher().publish,
      human({}).resolver,
      PATCHED,
    );
    expect(parked.status).toBe('blocked');
    const second = scriptedExec(
      { reviewer: [REJECT('run 2: the key is not unique'), APPROVE] },
      'second-',
    );
    const ungranted = await runGateCycle(
      state,
      gate(2),
      second.exec,
      publisher().publish,
      human({}).resolver,
      PATCHED,
    );
    expect(ungranted.status).toBe('blocked');
    expect(second.calls).toEqual([]);
    grantFixtureBudget(state, 'review', 2);
    const resumed = await runGateCycle(
      state,
      gate(2),
      second.exec,
      publisher().publish,
      human({}).resolver,
      PATCHED,
    );
    expect(resumed.status).toBe('success');
    expect(second.seen()).toEqual([
      {
        activityType: 'producer',
        stepId: 'gate-rr',
        cycle: 3,
        priorComments: [
          '[cycle 1][reviewer] run 1: the retry writes twice',
          '[cycle 2][reviewer] run 1: the retry writes twice',
        ],
      },
      { activityType: 'reviewer', stepId: 'gate-rr', cycle: 3 },
      {
        activityType: 'producer',
        stepId: 'gate-rr',
        cycle: 4,
        priorComments: [
          '[cycle 1][reviewer] run 1: the retry writes twice',
          '[cycle 2][reviewer] run 1: the retry writes twice',
          '[cycle 3][reviewer] run 2: the key is not unique',
        ],
      },
      { activityType: 'reviewer', stepId: 'gate-rr', cycle: 4 },
    ]);
    expect(state.cyclesUsedByStep.get(2)).toBe(4);
  });

  it('retries the failed author identity before reviewing its corrected delivery', async () => {
    const state = ctx();
    const first = scriptedExec({
      reviewer: [REJECT('the rollback order is not stated')],
      producer: [{ kind: 'throws', error: new Error('the worktree is gone') }],
    });
    expect(
      (
        await runGateCycle(
          state,
          gate(),
          first.exec,
          publisher().publish,
          human({}).resolver,
          PATCHED,
        )
      ).status,
    ).toBe('failed');
    const second = scriptedExec({ reviewer: [APPROVE] }, 'second-');
    const resumed = await runGateCycle(
      state,
      gate(),
      second.exec,
      publisher().publish,
      human({}).resolver,
      PATCHED,
    );
    expect(resumed.status).toBe('success');
    expect(second.seen()).toEqual([
      {
        activityType: 'producer',
        stepId: 'gate-rr',
        cycle: 2,
        priorComments: ['[cycle 1][reviewer] the rollback order is not stated'],
      },
      { activityType: 'reviewer', stepId: 'gate-rr', cycle: 2 },
    ]);
    expect(resumed.activityRecordIds).toEqual([
      'reviewer-1',
      'second-producer-1',
      'second-reviewer-1',
    ]);
  });
});
