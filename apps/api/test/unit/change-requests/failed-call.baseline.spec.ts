// Baseline pins (_plans/failure-logging-and-diagnosis.md, Phase 0 step 0.1), on unchanged
// production code: what a failed activity call becomes on the step today, per failure class.
//
// `failedCall` (shared-steps.ts) is private; its two callers are `runActivity` (a plain step)
// and the gate's `callOne` (reached through `runGateCycle`), so both are driven here with an
// execute function that rejects with what Temporal hands the workflow — failures built from the
// real `@temporalio/common` classes. Phase 2.2 adds type, timeout type, retryability and the
// activity type to these results; the LEADING TEXT of each reason must stay exactly as pinned,
// because decision code tests it:
//
//   - v9-workflow.ts `parkKind`: `startsWith('session capped')`, `includes('produced no verdict')`
//   - core/pipeline/in-flight/rules/session-capped.ts: `startsWith(SESSION_CAPPED_REASON)`
//   - rules/base-conflict.ts, core/decide/park-triage/state.ts, core/decide/act/park-resume.ts:
//     `includes(BASE_CONFLICT_REASON)`
//
// A change to any expectation below is deliberate and named in the phase that makes it.
//
// Step 2.2 (failure-logging-and-diagnosis) made one: every failed call now carries `failure` —
// the error's type, its failure kind, the timeout type, retryability, the ApplicationFailure
// type and the step's activity type, plus for an interruption the underlying text its fixed
// message drops. Each reason's text is unchanged, prefixes included.

import {
  ActivityFailure,
  ApplicationFailure,
  RetryState,
  TimeoutFailure,
} from '@temporalio/common';
import { describe, expect, it, vi } from 'vitest';
import {
  BASE_CONFLICT_REASON,
  baseConflictReason,
} from '../../../src/change-requests/core/domain/base-conflict.js';
import { SESSION_CAPPED_REASON } from '../../../src/change-requests/core/domain/park.js';
import type {
  StepFailure,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import {
  failureMessage,
  type HumanStepResolver,
  interruptionCauseOf,
  type PatchCheck,
  runActivity,
  unwinds,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import {
  RecordedActivityFailure,
  SessionCapped,
} from '../../../src/change-requests/infrastructure/temporal/workflows/workflow-state.js';

import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';

// ── Failures as the workflow's activity call rejects with them ──────────────────────────────

function activityFailure(cause: Error, message = 'Activity task failed'): ActivityFailure {
  return new ActivityFailure(
    message,
    'executeActivityFn',
    '7',
    RetryState.MAXIMUM_ATTEMPTS_REACHED,
    'worker-1',
    cause,
  );
}

function heartbeatTimeout(): ActivityFailure {
  return activityFailure(
    new TimeoutFailure('activity Heartbeat timeout', undefined, 'HEARTBEAT'),
    'Activity task timed out',
  );
}

function startToCloseTimeout(): ActivityFailure {
  return activityFailure(
    new TimeoutFailure('activity StartToClose timeout', undefined, 'START_TO_CLOSE'),
    'Activity task timed out',
  );
}

const SHUTDOWN_MESSAGE = 'Worker is shutting down and this activity did not complete in time';
function workerShutdown(): ActivityFailure {
  return activityFailure(
    ApplicationFailure.create({ message: SHUTDOWN_MESSAGE, type: 'WorkerShutdown' }),
  );
}

// How the activity's `BaseConflictError` / `BaseUncheckedError` arrives: Temporal converts a
// thrown Error into an ApplicationFailure whose type is the error's name.
const CONFLICT = baseConflictReason('develop', ['src/picker.ts']);
function baseConflict(): ActivityFailure {
  return activityFailure(
    ApplicationFailure.create({ message: CONFLICT, type: 'BaseConflictError' }),
  );
}
const UNCHECKED = 'Cannot check whether develop merges: fetch unavailable';
function baseUnchecked(): ActivityFailure {
  return activityFailure(
    ApplicationFailure.create({ message: UNCHECKED, type: 'BaseUncheckedError' }),
  );
}

function applicationFailure(): ActivityFailure {
  return activityFailure(
    ApplicationFailure.create({ message: 'the store is down', type: 'Error', nonRetryable: true }),
  );
}

// ── A plain step and a gate ─────────────────────────────────────────────────────────────────

const STEP: Extract<WorkflowStepRow, { kind: 'activity' }> = {
  id: 'step-3',
  stepIndex: 3,
  nextStepIndex: null,
  kind: 'activity',
  activityType: 'solution_architect',
  config: {},
};

const CTX = { correlationId: 'corr-1', changeRequestId: 'cr-1', currentPhaseId: null };
const PHASE_CTX = { correlationId: 'corr-1', changeRequestId: 'cr-1', currentPhaseId: 'phase-2' };

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('no person in this spec')),
  clearVerdicts: vi.fn(),
};

const SEAT = {
  stepId: 'step-3',
  phaseId: null,
  cycle: null,
  activityType: 'solution_architect',
  member: null,
};

// The `failure` each class yields (2.2), for a step of `activityType`.
function heartbeatFailure(activityType: string): StepFailure {
  return {
    type: 'TimeoutFailure',
    failureKind: 'timeout',
    timeoutType: 'HEARTBEAT',
    activityType,
    message: 'activity Heartbeat timeout',
  };
}
const SHUTDOWN_FAILURE: StepFailure = {
  type: 'ApplicationFailure',
  failureKind: 'application',
  nonRetryable: false,
  applicationType: 'WorkerShutdown',
  activityType: 'solution_architect',
  message: SHUTDOWN_MESSAGE,
};
const START_TO_CLOSE_FAILURE: StepFailure = {
  type: 'TimeoutFailure',
  failureKind: 'timeout',
  timeoutType: 'START_TO_CLOSE',
  activityType: 'solution_architect',
};
function applicationFailureOf(activityType: string): StepFailure {
  return {
    type: 'ApplicationFailure',
    failureKind: 'application',
    nonRetryable: true,
    applicationType: 'Error',
    activityType,
  };
}
function baseCheckFailureOf(applicationType: string, activityType: string): StepFailure {
  return {
    type: 'ApplicationFailure',
    failureKind: 'application',
    nonRetryable: false,
    applicationType,
    activityType,
  };
}

function step(error: unknown) {
  return runActivity(CTX, STEP, vi.fn().mockRejectedValue(error), NO_HUMAN);
}

const GATE: Extract<WorkflowStepRow, { kind: 'gate_cycle' }> = {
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
const PATCHED: PatchCheck = () => true;

function gate(error: unknown) {
  return runGateCycle(
    { ...CTX, cyclesUsedByStep: new Map<number, number>() },
    GATE,
    vi.fn().mockRejectedValue(error),
    vi.fn().mockResolvedValue(null),
    NO_HUMAN,
    PATCHED,
  );
}

// ── failureMessage ──────────────────────────────────────────────────────────────────────────

describe('failureMessage (baseline): the innermost non-empty message on the cause chain', () => {
  it('an ActivityFailure yields its cause’s message, never "Activity task failed"', () => {
    expect(failureMessage(applicationFailure())).toBe('the store is down');
    expect(failureMessage(heartbeatTimeout())).toBe('activity Heartbeat timeout');
    expect(failureMessage(startToCloseTimeout())).toBe('activity StartToClose timeout');
    expect(failureMessage(workerShutdown())).toBe(SHUTDOWN_MESSAGE);
  });

  it('a three-deep chain yields the deepest; an empty message on the way keeps the last one', () => {
    const deep = activityFailure(
      ApplicationFailure.create({
        message: 'middle',
        cause: new Error('root cause'),
      }),
    );
    expect(failureMessage(deep)).toBe('root cause');
    const emptyRoot = activityFailure(
      ApplicationFailure.create({
        message: 'middle',
        // eslint-disable-next-line unicorn/error-message -- the empty message is the case under test
        cause: new Error(''),
      }),
    );
    expect(failureMessage(emptyRoot)).toBe('middle');
  });

  it('RecordedActivityFailure wraps without changing the text', () => {
    expect(failureMessage(new RecordedActivityFailure('rec-1', applicationFailure()))).toBe(
      'the store is down',
    );
  });

  it('a non-Error is stringified; a plain Error is its own message', () => {
    expect(failureMessage('just text')).toBe('just text');
    expect(failureMessage({ code: 1 })).toBe('[object Object]');
    expect(failureMessage(new Error('plain'))).toBe('plain');
  });

  it('names no type, timeout type, activity type or retryability', () => {
    // Today the reason is only the text: what kind of failure it was is lost here.
    expect(failureMessage(startToCloseTimeout())).not.toMatch(/START_TO_CLOSE|executeActivityFn/);
    expect(failureMessage(applicationFailure())).not.toMatch(/nonRetryable|Error:/);
  });
});

describe('interruptionCauseOf (baseline)', () => {
  it('heartbeat and WorkerShutdown are interruptions; StartToClose and the rest are not', () => {
    expect(interruptionCauseOf(heartbeatTimeout())).toBe('heartbeat');
    expect(interruptionCauseOf(workerShutdown())).toBe('worker_shutdown');
    expect(interruptionCauseOf(new RecordedActivityFailure('r', heartbeatTimeout()))).toBe(
      'heartbeat',
    );
    expect(interruptionCauseOf(startToCloseTimeout())).toBeNull();
    expect(interruptionCauseOf(applicationFailure())).toBeNull();
    expect(interruptionCauseOf(baseConflict())).toBeNull();
    // Only an ActivityFailure is read: a bare TimeoutFailure is no interruption.
    expect(
      interruptionCauseOf(new TimeoutFailure('activity Heartbeat timeout', undefined, 'HEARTBEAT')),
    ).toBeNull();
  });
});

// ── failedCall through runActivity (a plain step) ───────────────────────────────────────────

describe('failedCall on a plain step (baseline), per failure class', () => {
  it('heartbeat timeout: the fixed interruption text, the inner text in `failure`', async () => {
    expect(unwinds(heartbeatTimeout())).toBe(false);
    expect(await step(heartbeatTimeout())).toEqual({
      parkOutcome: { kind: 'failure', reason: 'interrupted', code: 'heartbeat' },
      status: 'failed',
      activityRecordIds: [],
      outputData: null,
      errorMessage:
        'Interrupted: the worker stopped answering while the step ran (heartbeat timeout)',
      interrupted: { cause: 'heartbeat', seat: SEAT },
      // 2.2: the inner text the fixed message drops is kept beside it.
      failure: heartbeatFailure('solution_architect'),
    });
  });

  it('WorkerShutdown: the fixed interruption text, the core’s message in `failure`', async () => {
    expect(unwinds(workerShutdown())).toBe(false);
    const out = await step(workerShutdown());
    expect(out).toEqual({
      parkOutcome: { kind: 'failure', reason: 'interrupted', code: 'worker_shutdown' },
      status: 'failed',
      activityRecordIds: [],
      outputData: null,
      errorMessage: 'Interrupted: the worker shut down while the step ran',
      interrupted: { cause: 'worker_shutdown', seat: SEAT },
      failure: SHUTDOWN_FAILURE,
    });
    expect(out.errorMessage).not.toContain(SHUTDOWN_MESSAGE);
  });

  it('an interruption names the phase it ran in', async () => {
    const out = await runActivity(
      PHASE_CTX,
      STEP,
      vi.fn().mockRejectedValue(heartbeatTimeout()),
      NO_HUMAN,
    );
    expect(out.interrupted).toEqual({ cause: 'heartbeat', seat: { ...SEAT, phaseId: 'phase-2' } });
  });

  it('start-to-close timeout: a plain failure with the timeout’s text, no interruption', async () => {
    expect(await step(startToCloseTimeout())).toEqual({
      parkOutcome: { kind: 'failure', reason: 'crash' },
      status: 'failed',
      activityRecordIds: [],
      outputData: null,
      errorMessage: 'activity StartToClose timeout',
      failure: START_TO_CLOSE_FAILURE,
    });
  });

  it('base conflict: the check’s text, held by BASE_CONFLICT_REASON, marked `conflict`', async () => {
    const out = await step(baseConflict());
    expect(out).toEqual({
      parkOutcome: { kind: 'failure', reason: 'base_conflict' },
      status: 'failed',
      activityRecordIds: [],
      outputData: null,
      errorMessage: 'Merge conflict with develop in src/picker.ts',
      baseCheckFailure: 'conflict',
      failure: baseCheckFailureOf('BaseConflictError', 'solution_architect'),
    });
    expect(out.errorMessage?.startsWith(BASE_CONFLICT_REASON)).toBe(true);
  });

  it('base unchecked: the check’s text, marked `unchecked`', async () => {
    expect(await step(baseUnchecked())).toEqual({
      parkOutcome: { kind: 'failure', reason: 'base_unchecked' },
      status: 'failed',
      activityRecordIds: [],
      outputData: null,
      errorMessage: UNCHECKED,
      baseCheckFailure: 'unchecked',
      failure: baseCheckFailureOf('BaseUncheckedError', 'solution_architect'),
    });
  });

  it('a bare BaseConflictError (not wrapped by Temporal) keeps its text but is not marked', async () => {
    const bare = Object.assign(new Error(CONFLICT), { name: 'BaseConflictError' });
    const out = await step(bare);
    expect(out.errorMessage).toBe(CONFLICT);
    expect(out).not.toHaveProperty('baseCheckFailure');
  });

  it('plain application failure: the inner message, its type, activity and retryability in `failure`', async () => {
    expect(await step(applicationFailure())).toEqual({
      parkOutcome: { kind: 'failure', reason: 'crash' },
      status: 'failed',
      activityRecordIds: [],
      outputData: null,
      errorMessage: 'the store is down',
      failure: applicationFailureOf('solution_architect'),
    });
  });

  it('a recorded call: the record is both the step’s record and its failed record', async () => {
    expect(await step(new RecordedActivityFailure('rec-9', applicationFailure()))).toEqual({
      parkOutcome: { kind: 'failure', reason: 'crash' },
      status: 'failed',
      activityRecordIds: ['rec-9'],
      failedRecordIds: ['rec-9'],
      outputData: null,
      errorMessage: 'the store is down',
      failure: applicationFailureOf('solution_architect'),
    });
    expect(await step(new RecordedActivityFailure('rec-9', heartbeatTimeout()))).toMatchObject({
      activityRecordIds: ['rec-9'],
      failedRecordIds: ['rec-9'],
      interrupted: { cause: 'heartbeat' },
    });
  });

  it('a plain Error thrown by the call is a failure with its own text', async () => {
    expect(await step(new Error('boom'))).toEqual({
      parkOutcome: { kind: 'failure', reason: 'crash' },
      status: 'failed',
      activityRecordIds: [],
      outputData: null,
      errorMessage: 'boom',
      // No Temporal failure on the chain: the kind is unknown.
      failure: { type: 'Error', failureKind: 'unknown', activityType: 'solution_architect' },
    });
  });
});

// ── session capped ──────────────────────────────────────────────────────────────────────────

function capSlot(reason: 'budget' | 'max_turns') {
  return { reason, activityType: 'solution_architect', phaseId: null, stepKey: null };
}

describe('session capped (baseline): never a failedCall — it unwinds with its own reason', () => {
  it('SessionCapped unwinds out of the step and reads `session capped (<why>)`', async () => {
    for (const why of ['budget', 'max_turns'] as const) {
      const capped = new SessionCapped(capSlot(why), why);
      expect(unwinds(capped)).toBe(true);
      expect(capped.message).toBe(`session capped (${why})`);
      expect(capped.message.startsWith(SESSION_CAPPED_REASON)).toBe(true);
      expect(capped.message.startsWith('session capped')).toBe(true);
      await expect(step(capped)).rejects.toBe(capped);
    }
  });

  it('the prefix decision code tests is exactly "session capped"', () => {
    expect(SESSION_CAPPED_REASON).toBe('session capped');
  });
});

// ── failedCall through the gate (callOne) — no verdict ───────────────────────────────────────

describe('failedCall in a gate (baseline): a failed validator call parks the gate', () => {
  // Cycle 1 runs the validators only (the producer runs on a revise), so the rejected call
  // here is the validator's — `callOne` → `failedCall`.
  it('plain application failure: "<validator> produced no verdict: <inner message>"', async () => {
    const out = await gate(applicationFailure());
    expect(out).toEqual({
      parkOutcome: { kind: 'failure', reason: 'crash' },
      status: 'blocked',
      activityRecordIds: [],
      outputData: null,
      errorMessage: 'cr_reviewer produced no verdict: the store is down',
      failure: applicationFailureOf('cr_reviewer'),
      failedRecordIds: [],
    });
    expect(out.errorMessage?.includes('produced no verdict')).toBe(true);
  });

  it('start-to-close timeout: the timeout’s text behind the no-verdict prefix', async () => {
    const out = await gate(startToCloseTimeout());
    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toBe('cr_reviewer produced no verdict: activity StartToClose timeout');
    expect(out.failure).toEqual({ ...START_TO_CLOSE_FAILURE, activityType: 'cr_reviewer' });
  });

  it('base conflict: the check’s text ALONE — no "produced no verdict" prefix — marked `conflict`', async () => {
    // Fact pinned as found: base-conflict.ts's comment says the final review's gate prefixes the
    // check's text with "cr_reviewer produced no verdict: "; on this path it does not. Readers
    // match with `includes(BASE_CONFLICT_REASON)`, which holds either way.
    const out = await gate(baseConflict());
    expect(out).toEqual({
      parkOutcome: { kind: 'failure', reason: 'base_conflict' },
      status: 'blocked',
      activityRecordIds: [],
      outputData: null,
      errorMessage: CONFLICT,
      baseCheckFailure: 'conflict',
      failure: baseCheckFailureOf('BaseConflictError', 'cr_reviewer'),
    });
    expect(out.errorMessage?.includes(BASE_CONFLICT_REASON)).toBe(true);
    expect(out.errorMessage?.includes('produced no verdict')).toBe(false);
  });

  it('heartbeat timeout: "<validator>: <interruption text>", marked interrupted at its cycle', async () => {
    expect(await gate(heartbeatTimeout())).toEqual({
      parkOutcome: { kind: 'failure', reason: 'interrupted', code: 'heartbeat' },
      status: 'blocked',
      activityRecordIds: [],
      outputData: null,
      errorMessage:
        'cr_reviewer: Interrupted: the worker stopped answering while the step ran (heartbeat timeout)',
      interrupted: {
        cause: 'heartbeat',
        seat: {
          stepId: 'step-8',
          phaseId: null,
          cycle: 1,
          activityType: 'cr_reviewer',
          member: null,
        },
      },
      failure: heartbeatFailure('cr_reviewer'),
      failedRecordIds: [],
    });
  });

  it('the prefix decision code tests is exactly "Merge conflict with "', () => {
    expect(BASE_CONFLICT_REASON).toBe('Merge conflict with ');
  });
});
