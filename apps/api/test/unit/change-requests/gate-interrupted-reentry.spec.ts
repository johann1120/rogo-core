import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// An interrupted review gate re-enters where it stopped (_plans/mvp-rework/01-session-resume.md,
// Decision 7, "Gates"; intended baseline change 9). Driven through `runGateCycle` directly, with
// scripted activity calls: a reviewer whose run died on its heartbeat, or a producer whose revise
// turn the worker shut down under, parks the gate as interrupted — before any verdict is read —
// and leaves its cursor in the run's slot; the next entry of the same gate starts at that cycle
// and runs only the seats with no decision. A history from before the marker reads it as it did
// then: a no-verdict, and Resume re-runs the gate from cycle 1.

import {
  ActivityFailure,
  ApplicationFailure,
  RetryState,
  TimeoutFailure,
} from '@temporalio/common';
import { describe, expect, it, vi } from 'vitest';
import type { ExecuteActivityInput } from '../../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import type { ExecuteActivityFnResult } from '../../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  emptyGateCursorSlot,
  type GateCursorSlot,
} from '../../../src/change-requests/infrastructure/temporal/workflows/gate-cursor.js';
import {
  type HumanStepResolver,
  interruptionCauseOf,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { RecordedActivityFailure } from '../../../src/change-requests/infrastructure/temporal/workflows/workflow-state.js';

const MARKER = 'interrupted-gate-reentry';

type Gate = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;

function gate(id = 'gate-6', stepIndex = 6): Gate {
  return {
    id,
    stepIndex,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: ['rev_a', 'rev_b'],
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('no person in this spec')),
  clearVerdicts: vi.fn(),
};

function heartbeatTimeout(): ActivityFailure {
  return new ActivityFailure(
    'Activity task timed out',
    'executeActivityFn',
    '1',
    RetryState.MAXIMUM_ATTEMPTS_REACHED,
    'worker-1',
    new TimeoutFailure('activity Heartbeat timeout', undefined, 'HEARTBEAT'),
  );
}

function workerShutdown(): ActivityFailure {
  return new ActivityFailure(
    'Activity task failed',
    'executeActivityFn',
    '1',
    RetryState.MAXIMUM_ATTEMPTS_REACHED,
    'worker-1',
    ApplicationFailure.create({ message: 'Worker is shutting down', type: 'WorkerShutdown' }),
  );
}

function startToCloseTimeout(): ActivityFailure {
  return new ActivityFailure(
    'Activity task timed out',
    'executeActivityFn',
    '1',
    RetryState.MAXIMUM_ATTEMPTS_REACHED,
    'worker-1',
    new TimeoutFailure('activity StartToClose timeout', undefined, 'START_TO_CLOSE'),
  );
}

type Answer = 'approve' | 'reject' | 'revised' | Error;

// The calls the gate made, `<activityType>@<cycle>`, and their inputs; each call answers the next
// scripted answer for its `<activityType>@<cycle>`.
interface Published {
  type: string;
  data: Record<string, unknown>;
}

function publisher() {
  return vi.fn((_event: Published): Promise<void> => Promise.resolve());
}

// The cycles of the rounds the gate published as iterated.
function iteratedCycles(publish: ReturnType<typeof publisher>): unknown[] {
  return publish.mock.calls
    .filter(([e]) => e.type === 'cr.gate.cycle.iterated')
    .map(([e]) => e.data['cycle']);
}

function scripted(scriptOf: Record<string, Answer[]>) {
  const script = new Map(Object.entries(scriptOf));
  const calls: string[] = [];
  const inputs: ExecuteActivityInput[] = [];
  let n = 0;
  const exec = (input: ExecuteActivityInput): Promise<ExecuteActivityFnResult> => {
    const key = `${input.activityType}@${String(input.cycle ?? 0)}`;
    calls.push(key);
    inputs.push(input);
    const answer = script.get(key)?.shift();
    if (answer === undefined) return Promise.reject(new Error(`unscripted call ${key}`));
    if (answer instanceof Error) return Promise.reject(answer);
    n += 1;
    const outputData =
      answer === 'revised'
        ? { shape: 'raw', summary: 'revised' }
        : {
            decision: answer === 'approve' ? 'approved' : 'rejected',
            comments: answer === 'reject' ? `${input.activityType} wants changes` : '',
          };
    return Promise.resolve({
      activityRecordId: `rec-${String(n)}`,
      result: { status: 'success', outputData, artifacts: [] } as never,
    });
  };
  return { exec: vi.fn(exec), calls, inputs };
}

function context(slot: GateCursorSlot) {
  return {
    correlationId: 'corr-1',
    changeRequestId: 'cr-1',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
    gateCursor: slot,
  };
}

function patchedWith(answer: boolean) {
  const asked: string[] = [];
  return {
    asked,
    patched: (id: string): boolean => {
      asked.push(id);
      return id === MARKER ? answer : true;
    },
  };
}

describe('interruptionCauseOf', () => {
  it('a heartbeat timeout and a WorkerShutdown failure are interruptions; a start-to-close timeout is not', () => {
    expect(interruptionCauseOf(heartbeatTimeout())).toBe('heartbeat');
    expect(interruptionCauseOf(workerShutdown())).toBe('worker_shutdown');
    expect(interruptionCauseOf(startToCloseTimeout())).toBeNull();
    expect(interruptionCauseOf(new Error('boom'))).toBeNull();
    expect(
      interruptionCauseOf(new RecordedActivityFailure('exact-record', heartbeatTimeout())),
    ).toBe('heartbeat');
    expect(interruptionCauseOf(new RecordedActivityFailure('exact-record', workerShutdown()))).toBe(
      'worker_shutdown',
    );
  });
});

describe('an interrupted reviewer: the gate re-enters at its cycle, running only the seat with no decision', () => {
  it('parks interrupted at cycle 2, then re-runs only rev_b at cycle 2', async () => {
    const slot = emptyGateCursorSlot();
    const ctx = context(slot);
    const { exec, calls, inputs } = scripted({
      'rev_a@1': ['reject'],
      'rev_b@1': ['approve'],
      'producer@2': ['revised'],
      'rev_a@2': ['approve'],
      'rev_b@2': [heartbeatTimeout(), 'approve'],
    });
    const publish = publisher();
    const { patched, asked } = patchedWith(true);

    const parked = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, patched);
    expect(parked.status).toBe('blocked');
    expect(parked.errorMessage).toBe(
      'rev_b: Interrupted: the worker stopped answering while the step ran (heartbeat timeout)',
    );
    expect(parked.interrupted).toEqual({
      cause: 'heartbeat',
      seat: { stepId: 'gate-6', phaseId: null, cycle: 2, activityType: 'rev_b', member: null },
    });
    expect(asked.filter((id) => id === MARKER)).toHaveLength(1);
    // Read before any verdict: no no-verdict marker asked, no iterated round published for cycle 2.
    expect(asked).not.toContain('gate-no-verdict');
    expect(iteratedCycles(publish)).toEqual([1]);
    expect(slot.held).toMatchObject({ stepId: 'gate-6', stepIndex: 6, at: 'validators', cycle: 2 });
    expect([...(slot.held?.decided.keys() ?? [])]).toEqual(['rev_a']);

    // Resume: the same gate re-enters at cycle 2 and asks rev_b alone.
    calls.length = 0;
    const done = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, patched);
    expect(done.status).toBe('success');
    expect(calls).toEqual(['rev_b@2']);
    expect(slot.held).toBeNull();
    // Every record of the gate's run, the interrupted round's kept one included, once each.
    expect(done.activityRecordIds).toEqual(['rec-1', 'rec-2', 'rec-3', 'rec-4', 'rec-5']);
    // The interrupted seat runs again under the same step and cycle, so it finds its anchor.
    expect(inputs.at(-1)).toMatchObject({ activityType: 'rev_b', stepId: 'gate-6', cycle: 2 });
  });

  it('a WorkerShutdown result from the activity itself parks the same way', async () => {
    const slot = emptyGateCursorSlot();
    const ctx = context(slot);
    let reviewerRuns = 0;
    const exec = vi.fn((input: ExecuteActivityInput): Promise<ExecuteActivityFnResult> => {
      reviewerRuns += 1;
      if (input.activityType === 'rev_b' && reviewerRuns <= 2) {
        return Promise.resolve({
          activityRecordId: 'rec-interrupted',
          result: {
            status: 'failed',
            outputData: null,
            artifacts: [],
            errorMessage: 'Interrupted: the worker shut down while the step ran',
          },
          interrupted: {
            cause: 'worker_shutdown',
            seat: {
              stepId: 'gate-6',
              phaseId: null,
              cycle: 1,
              activityType: 'rev_b',
              member: null,
            },
          },
        });
      }
      return Promise.resolve({
        activityRecordId: `rec-${input.activityType}`,
        result: {
          status: 'success',
          outputData: { decision: 'approved' } as never,
          artifacts: [],
        },
      });
    });
    const { patched } = patchedWith(true);
    const publish = publisher();

    const parked = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, patched);
    expect(parked.status).toBe('blocked');
    expect(parked.interrupted?.cause).toBe('worker_shutdown');
    expect(parked.activityRecordIds).toEqual(['rec-rev_a', 'rec-interrupted']);

    exec.mockClear();
    const done = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, patched);
    expect(done.status).toBe('success');
    expect(exec.mock.calls.map(([i]) => i.activityType)).toEqual(['rev_b']);
  });
});

describe('an interrupted revise turn: the gate re-enters at the producer', () => {
  it('parks interrupted after cycle 1, then revises under cycle 2 with cycle 1 comments, and reviews', async () => {
    const slot = emptyGateCursorSlot();
    const ctx = context(slot);
    const { exec, calls, inputs } = scripted({
      'rev_a@1': ['reject'],
      'rev_b@1': ['approve'],
      'producer@2': [workerShutdown(), 'revised'],
      'rev_a@2': ['approve'],
      'rev_b@2': ['approve'],
    });
    const publish = publisher();
    const { patched } = patchedWith(true);

    const parked = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, patched);
    expect(parked.status).toBe('failed');
    expect(parked.errorMessage).toBe(
      'producer: Interrupted: the worker shut down while the step ran',
    );
    expect(parked.interrupted).toEqual({
      cause: 'worker_shutdown',
      seat: { stepId: 'gate-6', phaseId: null, cycle: 2, activityType: 'producer', member: null },
    });
    expect(slot.held).toMatchObject({ at: 'revise', cycle: 2 });

    calls.length = 0;
    const done = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, patched);
    expect(done.status).toBe('success');
    expect(calls).toEqual(['producer@2', 'rev_a@2', 'rev_b@2']);
    // The revise turn is handed what cycle 1 rejected, as an uninterrupted one would be.
    const revise = inputs.find((i, idx) => i.activityType === 'producer' && idx > 2);
    expect(revise?.priorComments).toEqual(['[cycle 1][rev_a] rev_a wants changes']);
    // cycle 1's round is not published again.
    expect(iteratedCycles(publish)).toEqual([1]);
  });
});

describe('the marker, and the slot', () => {
  it('a history from before the marker reads the interruption as a no-verdict, and re-runs from cycle 1', async () => {
    const slot = emptyGateCursorSlot();
    const ctx = context(slot);
    const { exec, calls } = scripted({
      'rev_a@1': ['approve', 'approve'],
      'rev_b@1': [heartbeatTimeout(), 'approve'],
    });
    const { patched, asked } = patchedWith(false);
    const publish = publisher();

    const parked = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, patched);
    expect(parked.status).toBe('blocked');
    expect(parked.errorMessage).toBe(
      'rev_b produced no verdict: Interrupted: the worker stopped answering while the step ran (heartbeat timeout)',
    );
    expect(parked).not.toHaveProperty('interrupted');
    expect(asked).toContain(MARKER);
    expect(slot.held).toBeNull();

    calls.length = 0;
    const done = await runGateCycle(ctx, gate(), exec, publish, NO_HUMAN, patched);
    expect(done.status).toBe('success');
    expect(calls).toEqual(['rev_a@1', 'rev_b@1']);
  });

  it('a round with no interruption never asks the marker', async () => {
    const { exec } = scripted({ 'rev_a@1': ['approve'], 'rev_b@1': ['approve'] });
    const { patched, asked } = patchedWith(true);
    const out = await runGateCycle(
      context(emptyGateCursorSlot()),
      gate(),
      exec,
      publisher(),
      NO_HUMAN,
      patched,
    );
    expect(out.status).toBe('success');
    expect(asked).not.toContain(MARKER);
  });

  it("another gate's cursor is dropped: this gate starts at cycle 1 and the slot is emptied", async () => {
    const slot = emptyGateCursorSlot();
    const ctx = context(slot);
    const first = scripted({ 'rev_a@1': ['approve'], 'rev_b@1': [heartbeatTimeout()] });
    const { patched } = patchedWith(true);
    const publish = publisher();
    await runGateCycle(ctx, gate('gate-4', 4), first.exec, publish, NO_HUMAN, patched);
    expect(slot.held?.stepId).toBe('gate-4');

    const other = scripted({ 'rev_a@1': ['approve'], 'rev_b@1': ['approve'] });
    const done = await runGateCycle(ctx, gate(), other.exec, publish, NO_HUMAN, patched);
    expect(done.status).toBe('success');
    expect(other.calls).toEqual(['rev_a@1', 'rev_b@1']);
    expect(slot.held).toBeNull();
  });
});
