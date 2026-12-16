// describeTemporalFailure (_plans/failure-logging-and-diagnosis.md, 1.2): the portable
// description plus what Temporal's failure classes say, built from the real
// `@temporalio/common` classes the workflow sees.

import {
  ActivityFailure,
  ApplicationFailure,
  CancelledFailure,
  ChildWorkflowFailure,
  RetryState,
  ServerFailure,
  TerminatedFailure,
  TimeoutFailure,
  type TimeoutType,
} from '@temporalio/common';
import { describe, expect, it } from 'vitest';

import { RecordedActivityFailure } from '../../../src/change-requests/infrastructure/temporal/workflows/workflow-state.js';
import { describeTemporalFailure } from '../../../src/shared/infrastructure/temporal/describe-temporal-failure.js';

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

const ACTIVITY = { activityType: 'executeActivityFn', activityId: '7' };

describe('describeTemporalFailure: each failure class on its own', () => {
  it('ApplicationFailure: kind application, its type and retryability', () => {
    const out = describeTemporalFailure(
      ApplicationFailure.create({
        message: 'the store is down',
        type: 'StoreDown',
        nonRetryable: true,
      }),
    );
    expect(out).toEqual({
      message: 'the store is down',
      type: 'ApplicationFailure',
      chain: [{ type: 'ApplicationFailure', message: 'the store is down' }],
      failureKind: 'application',
      nonRetryable: true,
      applicationType: 'StoreDown',
    });
  });

  it('a retryable ApplicationFailure says nonRetryable: false', () => {
    const out = describeTemporalFailure(ApplicationFailure.retryable('again', 'Flaky'));
    expect(out).toMatchObject({
      failureKind: 'application',
      nonRetryable: false,
      applicationType: 'Flaky',
    });
  });

  it.each([
    'START_TO_CLOSE',
    'SCHEDULE_TO_START',
    'SCHEDULE_TO_CLOSE',
    'HEARTBEAT',
  ] as const)('TimeoutFailure %s: kind timeout with its timeout type', (timeoutType: TimeoutType) => {
    const out = describeTemporalFailure(
      new TimeoutFailure(`activity ${timeoutType} timeout`, undefined, timeoutType),
    );
    expect(out).toEqual({
      message: `activity ${timeoutType} timeout`,
      type: 'TimeoutFailure',
      chain: [{ type: 'TimeoutFailure', message: `activity ${timeoutType} timeout` }],
      failureKind: 'timeout',
      timeoutType,
    });
  });

  it('ServerFailure: kind server with its retryability', () => {
    expect(describeTemporalFailure(new ServerFailure('server said no', true))).toMatchObject({
      message: 'server said no',
      failureKind: 'server',
      nonRetryable: true,
    });
  });

  it('CancelledFailure: kind cancelled', () => {
    const out = describeTemporalFailure(new CancelledFailure('cancelled by request'));
    expect(out).toEqual({
      message: 'cancelled by request',
      type: 'CancelledFailure',
      chain: [{ type: 'CancelledFailure', message: 'cancelled by request' }],
      failureKind: 'cancelled',
    });
  });

  it('TerminatedFailure: kind terminated', () => {
    expect(describeTemporalFailure(new TerminatedFailure('terminated'))).toMatchObject({
      message: 'terminated',
      failureKind: 'terminated',
    });
  });

  it('a plain Error or a non-Error: kind unknown', () => {
    expect(describeTemporalFailure(new Error('boom'))).toEqual({
      message: 'boom',
      type: 'Error',
      chain: [{ type: 'Error', message: 'boom' }],
      failureKind: 'unknown',
    });
    expect(describeTemporalFailure('text')).toMatchObject({
      message: 'text',
      failureKind: 'unknown',
    });
  });
});

describe('describeTemporalFailure: an ActivityFailure wrapping each class', () => {
  it('ApplicationFailure under it: the inner message, the activity named', () => {
    const out = describeTemporalFailure(
      activityFailure(
        ApplicationFailure.create({
          message: 'the store is down',
          type: 'Error',
          nonRetryable: true,
        }),
      ),
    );
    expect(out).toEqual({
      message: 'the store is down',
      type: 'ApplicationFailure',
      chain: [
        { type: 'ActivityFailure', message: 'Activity task failed' },
        { type: 'ApplicationFailure', message: 'the store is down' },
      ],
      failureKind: 'application',
      nonRetryable: true,
      applicationType: 'Error',
      ...ACTIVITY,
    });
  });

  it.each([
    'START_TO_CLOSE',
    'SCHEDULE_TO_START',
    'SCHEDULE_TO_CLOSE',
    'HEARTBEAT',
  ] as const)('TimeoutFailure %s under it: kind timeout, the timeout type, the activity named', (timeoutType: TimeoutType) => {
    const out = describeTemporalFailure(
      activityFailure(
        new TimeoutFailure('timed out', undefined, timeoutType),
        'Activity task timed out',
      ),
    );
    expect(out).toMatchObject({
      message: 'timed out',
      failureKind: 'timeout',
      timeoutType,
      ...ACTIVITY,
    });
  });

  it('a timeout whose cause is the last attempt’s ApplicationFailure is still a timeout', () => {
    const timeout = new TimeoutFailure(
      'activity StartToClose timeout',
      undefined,
      'START_TO_CLOSE',
    );
    (timeout as { cause?: Error }).cause = ApplicationFailure.create({
      message: 'last attempt',
      type: 'Boom',
    });
    const out = describeTemporalFailure(activityFailure(timeout));
    expect(out).toMatchObject({
      message: 'last attempt',
      failureKind: 'timeout',
      timeoutType: 'START_TO_CLOSE',
    });
    expect(out).not.toHaveProperty('applicationType');
  });

  it('ServerFailure, CancelledFailure and TerminatedFailure under it', () => {
    expect(describeTemporalFailure(activityFailure(new ServerFailure('srv', false)))).toMatchObject(
      {
        failureKind: 'server',
        nonRetryable: false,
        ...ACTIVITY,
      },
    );
    expect(describeTemporalFailure(activityFailure(new CancelledFailure('gone')))).toMatchObject({
      failureKind: 'cancelled',
      ...ACTIVITY,
    });
    expect(describeTemporalFailure(activityFailure(new TerminatedFailure('ended')))).toMatchObject({
      failureKind: 'terminated',
      ...ACTIVITY,
    });
  });

  it('WorkerShutdown: kind application, its type named', () => {
    const out = describeTemporalFailure(
      activityFailure(
        ApplicationFailure.create({ message: 'shutting down', type: 'WorkerShutdown' }),
      ),
    );
    expect(out).toMatchObject({ failureKind: 'application', applicationType: 'WorkerShutdown' });
  });

  it('a ChildWorkflowFailure is a wrapper too', () => {
    const child = new ChildWorkflowFailure(
      'default',
      { workflowId: 'child-1', runId: 'run-1' },
      'childWorkflow',
      RetryState.NON_RETRYABLE_FAILURE,
      ApplicationFailure.create({ message: 'child broke', type: 'ChildBroke' }),
    );
    expect(describeTemporalFailure(child)).toMatchObject({
      message: 'child broke',
      failureKind: 'application',
      applicationType: 'ChildBroke',
    });
  });
});

describe('describeTemporalFailure: chains', () => {
  it('RecordedActivityFailure around an ActivityFailure: the record id, the activity, the kind', () => {
    const out = describeTemporalFailure(
      new RecordedActivityFailure(
        'rec-9',
        activityFailure(new TimeoutFailure('activity Heartbeat timeout', undefined, 'HEARTBEAT')),
      ),
    );
    expect(out).toEqual({
      message: 'activity Heartbeat timeout',
      type: 'TimeoutFailure',
      chain: [
        { type: 'RecordedActivityFailure', message: 'Activity task failed' },
        { type: 'ActivityFailure', message: 'Activity task failed' },
        { type: 'TimeoutFailure', message: 'activity Heartbeat timeout' },
      ],
      activityRecordId: 'rec-9',
      failureKind: 'timeout',
      timeoutType: 'HEARTBEAT',
      ...ACTIVITY,
    });
  });

  it('a three-deep chain: the root’s message, the ApplicationFailure’s kind and type', () => {
    const out = describeTemporalFailure(
      activityFailure(
        ApplicationFailure.create({
          message: 'middle',
          type: 'Middle',
          cause: new Error('root cause'),
        }),
      ),
    );
    expect(out).toMatchObject({
      message: 'root cause',
      type: 'Error',
      failureKind: 'application',
      applicationType: 'Middle',
    });
    expect(out.chain).toHaveLength(3);
  });

  it('a chain over five deep is bounded; a message over 1 KB is cut in the chain', () => {
    let inner: Error = new Error('y'.repeat(2000));
    for (let level = 0; level < 5; level += 1) {
      inner = ApplicationFailure.create({ message: `level ${level}`, type: 'L', cause: inner });
    }
    const out = describeTemporalFailure(activityFailure(inner));
    expect(out.chain).toHaveLength(5);
    expect(out.chainOmitted).toBe(2);
    expect(out.chain.at(-1)?.message).toHaveLength(1024);
    expect(out.failureKind).toBe('application');
  });

  it('no stack, no Error instance, no undefined field: plain JSON', () => {
    const out = describeTemporalFailure(
      new RecordedActivityFailure(
        'rec-1',
        activityFailure(ApplicationFailure.create({ message: 'x', type: 'T' })),
      ),
    );
    expect(out).not.toHaveProperty('stack');
    expect(Object.values(out)).not.toContain(undefined);
    const text = JSON.stringify(out);
    expect(JSON.parse(text)).toEqual(out);
  });
});
