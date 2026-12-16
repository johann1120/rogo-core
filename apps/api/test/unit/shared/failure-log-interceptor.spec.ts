// The failure-log interceptor (_plans/failure-logging-and-diagnosis.md, 2.4 and 2.5): a failed
// attempt is logged inside the activity's correlation frame with its inner cause, and every
// attempt's serialized input and result size is logged at debug / warn / error.

import type { Context as ActivityContext } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import type pino from 'pino';
import { describe, expect, it } from 'vitest';
import { activityRecordIdFor } from '../../../src/change-requests/infrastructure/temporal/activity-record-id.js';
import { correlationStore } from '../../../src/logger.js';
import {
  FailureLogActivityInboundInterceptor,
  PAYLOAD_ERROR_BYTES,
  PAYLOAD_WARN_BYTES,
} from '../../../src/shared/infrastructure/temporal/failureLogInterceptor.js';

interface Line {
  level: 'debug' | 'warn' | 'error';
  fields: Record<string, unknown>;
  msg: string;
  // The correlation frame the line was written in — what getLogger() binds.
  correlationId: string | undefined;
}

function contextWith(attempt = 1) {
  return {
    info: {
      activityId: '42',
      activityType: 'executeActivityFn',
      attempt,
      workflowExecution: { workflowId: 'cr-abc', runId: 'run-1' },
    },
  } as unknown as ActivityContext;
}

function harness(options: { attempt?: number; measure?: (value: unknown) => number } = {}) {
  const lines: Line[] = [];
  const write =
    (level: Line['level']) =>
    (fields: Record<string, unknown>, msg: string): void => {
      lines.push({ level, fields, msg, correlationId: correlationStore.getStore()?.correlationId });
    };
  const logger = {
    debug: write('debug'),
    warn: write('warn'),
    error: write('error'),
  } as unknown as pino.Logger;
  const interceptor = new FailureLogActivityInboundInterceptor(
    contextWith(options.attempt),
    () => logger,
    ...(options.measure === undefined ? [] : [options.measure]),
  );
  return { interceptor, lines };
}

const INPUT = { correlationId: 'corr_step', changeRequestId: 'cr_1', activityType: 'developer' };

describe('FailureLogActivityInboundInterceptor — a failed attempt', () => {
  it('logs activity.attempt.failed in the correlation frame with the inner cause, and rethrows it unchanged', async () => {
    const { interceptor, lines } = harness({ attempt: 3 });
    const failure = ApplicationFailure.create({
      message: 'Activity task failed',
      type: 'CrNotFoundError',
      nonRetryable: true,
      cause: new Error('change request cr_1 not found'),
    });
    let seenInside: string | undefined;
    const thrown = await interceptor
      .execute({ args: [INPUT], headers: {} }, () => {
        seenInside = correlationStore.getStore()?.correlationId;
        return Promise.reject(failure);
      })
      .catch((error: unknown) => error);

    expect(thrown).toBe(failure);
    expect(seenInside).toBe('corr_step');
    const failed = lines.filter((line) => line.msg === 'activity.attempt.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      level: 'warn',
      correlationId: 'corr_step',
      fields: {
        activityType: 'executeActivityFn',
        stepActivityType: 'developer',
        attempt: 3,
        changeRequestId: 'cr_1',
        activityRecordId: activityRecordIdFor(contextWith().info),
        failureKind: 'application',
        applicationType: 'CrNotFoundError',
        nonRetryable: true,
        message: 'change request cr_1 not found',
        err: failure,
      },
    });
  });

  it('a plain Error is logged with its message and failureKind unknown', async () => {
    const { interceptor, lines } = harness();
    await expect(
      interceptor.execute({ args: [INPUT], headers: {} }, () =>
        Promise.reject(new TypeError('boom')),
      ),
    ).rejects.toThrow('boom');
    expect(lines.find((line) => line.msg === 'activity.attempt.failed')?.fields).toMatchObject({
      failureKind: 'unknown',
      message: 'boom',
      type: 'TypeError',
    });
  });

  it('an input without a correlation id logs outside any frame, and still logs', async () => {
    const { interceptor, lines } = harness();
    await expect(
      interceptor.execute({ args: [{ limit: 5 }], headers: {} }, () =>
        Promise.reject(new Error('sweep failed')),
      ),
    ).rejects.toThrow('sweep failed');
    const failed = lines.find((line) => line.msg === 'activity.attempt.failed');
    expect(failed?.correlationId).toBeUndefined();
    expect(failed?.fields).not.toHaveProperty('changeRequestId');
  });

  it('a successful attempt logs no failure', async () => {
    const { interceptor, lines } = harness();
    await expect(
      interceptor.execute({ args: [INPUT], headers: {} }, () => Promise.resolve('done')),
    ).resolves.toBe('done');
    expect(lines.some((line) => line.msg === 'activity.attempt.failed')).toBe(false);
  });
});

function sizeLines(lines: Line[]) {
  return lines.filter((line) => line.msg === 'activity.payload.size');
}

describe('FailureLogActivityInboundInterceptor — payload sizes', () => {
  it('a small input and result are logged at debug with their byte counts', async () => {
    const { interceptor, lines } = harness();
    await interceptor.execute({ args: [INPUT], headers: {} }, () => Promise.resolve({ ok: true }));
    const sizes = sizeLines(lines);
    expect(sizes.map((line) => [line.level, line.fields['direction']])).toEqual([
      ['debug', 'input'],
      ['debug', 'result'],
    ]);
    // `{"ok":true}` as the JSON payload converter encodes it.
    expect(sizes[1]?.fields['bytes']).toBe(11);
    expect(sizes[0]?.fields['bytes']).toBe(Buffer.byteLength(JSON.stringify(INPUT)));
    expect(sizes[0]?.correlationId).toBe('corr_step');
  });

  it('a result above 512 KB is a warn naming the largest fields', async () => {
    const { interceptor, lines } = harness();
    const result = { outputData: 'x'.repeat(600 * 1024), status: 'ok' };
    await interceptor.execute({ args: [INPUT], headers: {} }, () => Promise.resolve(result));
    const warn = sizeLines(lines).find((line) => line.fields['direction'] === 'result');
    expect(warn?.level).toBe('warn');
    expect(warn?.fields).toMatchObject({
      activityType: 'executeActivityFn',
      stepActivityType: 'developer',
      direction: 'result',
      limitBytes: PAYLOAD_WARN_BYTES,
    });
    const largest = warn?.fields['largestFields'] as { field: string; bytes: number }[];
    expect(largest[0]).toEqual({ field: 'outputData', bytes: 600 * 1024 + 2 });
    expect(largest.map((entry) => entry.field)).toEqual(['outputData', 'status']);
  });

  it('an input above 1.5 MB is an error naming the direction and the largest fields', async () => {
    const { interceptor, lines } = harness();
    const big = { ...INPUT, state: { blob: 'y'.repeat(1600 * 1024) } };
    const result = await interceptor.execute({ args: [big], headers: {} }, () =>
      Promise.resolve('done'),
    );
    expect(result).toBe('done');
    const error = sizeLines(lines).find((line) => line.fields['direction'] === 'input');
    expect(error?.level).toBe('error');
    expect(error?.fields).toMatchObject({
      activityType: 'executeActivityFn',
      direction: 'input',
      limitBytes: PAYLOAD_ERROR_BYTES,
    });
    expect((error?.fields['bytes'] as number) > PAYLOAD_ERROR_BYTES).toBe(true);
    const largest = error?.fields['largestFields'] as { field: string }[];
    expect(largest[0]?.field).toBe('state');
  });

  it('a failure to measure is logged and changes neither the result nor the thrown error', async () => {
    const measure = () => {
      throw new Error('cannot serialize');
    };
    const ok = harness({ measure });
    await expect(
      ok.interceptor.execute({ args: [INPUT], headers: {} }, () => Promise.resolve('done')),
    ).resolves.toBe('done');
    expect(
      ok.lines
        .filter((line) => line.msg === 'activity.payload.measure_failed')
        .map((line) => [line.level, line.fields['direction']]),
    ).toEqual([
      ['warn', 'input'],
      ['warn', 'result'],
    ]);

    const failing = harness({ measure });
    const boom = new Error('boom');
    await expect(
      failing.interceptor.execute({ args: [INPUT], headers: {} }, () => Promise.reject(boom)),
    ).rejects.toBe(boom);
  });

  it('a result the converter cannot encode is logged as a measuring failure, not thrown', async () => {
    const { interceptor, lines } = harness();
    await expect(
      interceptor.execute({ args: [INPUT], headers: {} }, () => Promise.resolve({ n: 10n })),
    ).resolves.toEqual({ n: 10n });
    expect(lines.some((line) => line.msg === 'activity.payload.measure_failed')).toBe(true);
  });
});
