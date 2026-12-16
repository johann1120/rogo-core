// Baseline pins (_plans/mvp-rework/01-session-resume.md, step 1), FLIPPED in step 9 (intended
// baseline changes 4 and 5). Before 01:
//
//   - a graceful worker shutdown cancelled the running activity; `execute-activity.ts` aborted the
//     executor with a plain `ActivityCancelledError` (no word of the shutdown) and the attempt
//     threw — the same as a cancel someone requested
//   - Temporal's core then reported that attempt as an `ApplicationFailure` of type
//     `WorkerShutdown` (`sdk-core/src/worker/activities.rs`, `worker_shutdown_failure`); the step's
//     catch did not unwind it and the step came back `failed` with the core's message, which
//     parked the CR as an error — no `interrupted` field
//   - a heartbeat timeout (the hard death's path) was the same: a `failed` step, nothing marking it
//
// Now: the abort is a `WorkerInterruptedError` and the attempt RETURNS a `failed` result marked
// `interrupted` (4); a `WorkerShutdown` failure and a heartbeat timeout each come back `failed`
// and marked `interrupted`, still not unwinding (5). A requested cancel is unchanged.
//
// The attempt's half (4) is held by execute-activity-interrupted.spec.ts; this file keeps the
// step catch's half (5).

import {
  ActivityFailure,
  ApplicationFailure,
  RetryState,
  TimeoutFailure,
} from '@temporalio/common';
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import type { HumanStepResolver } from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import {
  runActivity,
  unwinds,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';

const SHUTDOWN_MESSAGE = 'Worker is shutting down and this activity did not complete in time';

const STEP: Extract<WorkflowStepRow, { kind: 'activity' }> = {
  id: 'step-0',
  stepIndex: 0,
  nextStepIndex: null,
  kind: 'activity',
  activityType: 'solution_architect',
  config: {},
};

const CTX = { correlationId: 'corr-1', changeRequestId: 'cr-1', currentPhaseId: null };

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('no person in this spec')),
  clearVerdicts: vi.fn(),
};

// What the workflow's activity call rejects with when the worker shut down under the attempt.
function workerShutdownFailure(): ActivityFailure {
  return new ActivityFailure(
    'Activity task failed',
    'executeActivityFn',
    '1',
    RetryState.MAXIMUM_ATTEMPTS_REACHED,
    'worker-1',
    ApplicationFailure.create({ message: SHUTDOWN_MESSAGE, type: 'WorkerShutdown' }),
  );
}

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

const SEAT = {
  stepId: 'step-0',
  phaseId: null,
  cycle: null,
  activityType: 'solution_architect',
  member: null,
};

describe('the step catch: an interrupted attempt is a failed step marked interrupted (flipped)', () => {
  it('an ApplicationFailure of type WorkerShutdown does not unwind: `failed`, marked `worker_shutdown`', async () => {
    const error = workerShutdownFailure();
    expect(unwinds(error)).toBe(false);

    const out = await runActivity(CTX, STEP, vi.fn().mockRejectedValue(error), NO_HUMAN);
    expect(out).toEqual({
      parkOutcome: { kind: 'failure', reason: 'interrupted', code: 'worker_shutdown' },
      status: 'failed',
      activityRecordIds: [],
      outputData: null,
      errorMessage: 'Interrupted: the worker shut down while the step ran',
      interrupted: { cause: 'worker_shutdown', seat: SEAT },
      // failure-logging-and-diagnosis 2.2: the core's message the fixed text drops rides here.
      failure: {
        type: 'ApplicationFailure',
        failureKind: 'application',
        nonRetryable: false,
        applicationType: 'WorkerShutdown',
        activityType: 'solution_architect',
        message: SHUTDOWN_MESSAGE,
      },
    });
    expect(SHUTDOWN_MESSAGE).not.toBe(out.errorMessage);
  });

  it('a heartbeat timeout is the same: `failed`, marked `heartbeat`', async () => {
    const error = heartbeatTimeout();
    expect(unwinds(error)).toBe(false);

    const out = await runActivity(CTX, STEP, vi.fn().mockRejectedValue(error), NO_HUMAN);
    expect(out.status).toBe('failed');
    expect(out.errorMessage).toBe(
      'Interrupted: the worker stopped answering while the step ran (heartbeat timeout)',
    );
    expect(out.interrupted).toEqual({ cause: 'heartbeat', seat: SEAT });
  });
});
