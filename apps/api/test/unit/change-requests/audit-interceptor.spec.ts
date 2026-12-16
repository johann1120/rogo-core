// The audit interceptor (audit-pipeline Phase 2): `activity.started` before
// the activity function, `activity.finished` in `finally` — so a throw is a
// `failed` row, not a missing one — both carrying the record id derived from
// the Temporal identity and never read from the arguments.

import { FAILURE_MESSAGE_MAX_CHARS } from '@rogo/audit-events';
import type { Context as ActivityContext } from '@temporalio/activity';
import { ApplicationFailure } from '@temporalio/common';
import { afterEach, describe, expect, it } from 'vitest';
import {
  recordActivityCost,
  resetActivityCostSlate,
} from '../../../src/change-requests/core/ports/ActivityCostSlate.port.js';
import { activityRecordIdFor } from '../../../src/change-requests/infrastructure/temporal/activity-record-id.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { AuditActivityInboundInterceptor } from '../../../src/shared/infrastructure/temporal/auditInterceptor.js';

function contextWith(over: { attempt?: number; activityType?: string; activityId?: string }) {
  return {
    info: {
      activityId: over.activityId ?? '42',
      activityType: over.activityType ?? 'executeActivity',
      attempt: over.attempt ?? 1,
      workflowExecution: { workflowId: 'cr-abc', runId: 'run-1' },
    },
  } as unknown as ActivityContext;
}

const EXECUTE_INPUT = {
  correlationId: 'corr_step',
  activityType: 'developer',
  changeRequestId: 'cr_1',
  phaseId: 'ph_1',
};

function harness(over: Parameters<typeof contextWith>[0] = {}) {
  const emitter = new FakeAuditEmitter();
  let now = 1000;
  const interceptor = new AuditActivityInboundInterceptor(
    contextWith(over),
    () => emitter,
    () => now,
  );
  return { emitter, interceptor, advance: (ms: number) => (now += ms) };
}

describe('AuditActivityInboundInterceptor', () => {
  it('brackets a successful activity with started/finished on the same record id', async () => {
    const { emitter, interceptor, advance } = harness();
    const result = await interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () => {
      advance(250);
      return Promise.resolve('done');
    });
    expect(result).toBe('done');

    const recordId = activityRecordIdFor(contextWith({}).info);
    expect(emitter.events.map((event) => event.type)).toEqual([
      'activity.started',
      'activity.finished',
    ]);
    const [started, finished] = emitter.events;
    expect(started).toMatchObject({
      correlationId: 'corr_step',
      subject: {
        activityRecordId: recordId,
        changeRequestId: 'cr_1',
        activityType: 'developer',
        phaseId: 'ph_1',
      },
      payload: {
        temporal: { workflowId: 'cr-abc', runId: 'run-1', activityId: '42', attempt: 1 },
        activityFn: 'executeActivity',
      },
    });
    expect(finished).toMatchObject({
      correlationId: 'corr_step',
      subject: started?.subject,
      payload: { status: 'ok', durationMs: 250, attempt: 1 },
    });
    expect(finished?.payload).not.toHaveProperty('errorType');
  });

  it('a throwing activity yields finished: failed with the error type, and rethrows', async () => {
    const { emitter, interceptor } = harness();
    class BoomError extends Error {}
    await expect(
      interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () =>
        Promise.reject(new BoomError('boom')),
      ),
    ).rejects.toBeInstanceOf(BoomError);
    expect(emitter.ofType('activity.finished')[0]?.payload).toMatchObject({
      status: 'failed',
      errorType: 'BoomError',
      attempt: 1,
    });
  });

  // failure-logging-and-diagnosis 2.4 — what failed, beyond the error's class.
  it('a failed row carries the failure type, nonRetryable and the inner message', async () => {
    const { emitter, interceptor } = harness();
    const failure = ApplicationFailure.create({
      message: 'wrapper',
      type: 'CrNotFoundError',
      nonRetryable: true,
      cause: new Error('change request cr_1 not found'),
    });
    await expect(
      interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () => Promise.reject(failure)),
    ).rejects.toBe(failure);
    expect(emitter.ofType('activity.finished')[0]?.payload).toMatchObject({
      status: 'failed',
      errorType: 'ApplicationFailure',
      failureType: 'CrNotFoundError',
      nonRetryable: true,
      failureMessage: 'change request cr_1 not found',
    });
  });

  it('caps the failure message and leaves off what a plain error does not say', async () => {
    const { emitter, interceptor } = harness();
    await expect(
      interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () =>
        Promise.reject(new Error('z'.repeat(1000))),
      ),
    ).rejects.toThrow();
    const payload = emitter.ofType('activity.finished')[0]?.payload as Record<string, unknown>;
    const message = payload['failureMessage'] as string;
    expect(message).toHaveLength(FAILURE_MESSAGE_MAX_CHARS);
    expect(message.endsWith('…')).toBe(true);
    expect(payload).not.toHaveProperty('failureType');
    expect(payload).not.toHaveProperty('nonRetryable');
  });

  it('an ok row carries no failure facts', async () => {
    const { emitter, interceptor } = harness();
    await interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () => Promise.resolve(1));
    const payload = emitter.ofType('activity.finished')[0]?.payload;
    expect(payload).not.toHaveProperty('failureMessage');
    expect(payload).not.toHaveProperty('failureType');
  });

  it('a retry keeps the record id and reports attempt 2', async () => {
    const { emitter, interceptor } = harness({ attempt: 2 });
    await interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () => Promise.resolve(1));
    const first = activityRecordIdFor(contextWith({ attempt: 1 }).info);
    for (const event of emitter.events) {
      expect(event.subject.activityRecordId).toBe(first);
    }
    expect(emitter.ofType('activity.started')[0]?.payload.temporal.attempt).toBe(2);
    expect(emitter.ofType('activity.finished')[0]?.payload.attempt).toBe(2);
  });

  it('an activity whose input carries no CR is still recorded, without CR fields', async () => {
    const { emitter, interceptor } = harness({ activityType: 'runInvariantSweep' });
    await interceptor.execute({ args: [{ limit: 5 }], headers: {} }, () => Promise.resolve());
    const started = emitter.ofType('activity.started')[0];
    expect(started?.subject).toEqual({
      activityRecordId: activityRecordIdFor(contextWith({}).info),
    });
    expect(started?.payload.activityFn).toBe('runInvariantSweep');
    expect(started).not.toHaveProperty('correlationId');
  });

  it('never lets the emitter fail the activity', async () => {
    const throwing = {
      emit: () => {
        throw new Error('emitter down');
      },
    };
    const interceptor = new AuditActivityInboundInterceptor(contextWith({}), () => throwing);
    await expect(
      interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () => Promise.resolve('ok')),
    ).resolves.toBe('ok');
  });
});

// ── What the attempt consumed ────────────────────────────────────────────
//
// The interceptor cannot read tokens or money off `next(input)` — that return
// is an opaque `unknown` and it brackets activities with no model at all. The
// executor leaves them on the slate; this picks them up by record id.
// `_plans/audit-step-tokens-cost-and-time.md` Phase 2.

describe('AuditActivityInboundInterceptor — cost on activity.finished', () => {
  // Narrowed by a check rather than an assertion: both `no-non-null-assertion`
  // and `non-nullable-type-assertion-style` are on, so neither `!` nor `as`
  // is available here.
  const recordId = ((): string => {
    const id = activityRecordIdFor(contextWith({}).info);
    if (id === null) throw new Error('the fixture context must yield a record id');
    return id;
  })();

  afterEach(() => {
    resetActivityCostSlate();
  });

  it('reports what the executor left on the slate', async () => {
    const { emitter, interceptor } = harness();
    await interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () => {
      // Stands in for the executor, which writes on its way out — strictly
      // before the interceptor's `finally`.
      recordActivityCost(recordId, {
        tokensInput: 40_410,
        tokensCachedInput: 38_770,
        tokensOutput: 83,
        costUsd: 0.000_421_2,
        model: '@preset/rogo-qwen3-8-flash',
        answeredModel: 'qwen/qwen3-coder-next',
        provider: 'openrouter',
      });
      return Promise.resolve('done');
    });
    expect(emitter.events.at(-1)).toMatchObject({
      type: 'activity.finished',
      payload: {
        status: 'ok',
        tokensInput: 40_410,
        tokensCachedInput: 38_770,
        tokensOutput: 83,
        costUsd: 0.000_421_2,
        answeredModel: 'qwen/qwen3-coder-next',
        provider: 'openrouter',
      },
    });
  });

  it('reports where the time went when the executor left it (cr-retro 1.6)', async () => {
    const { emitter, interceptor } = harness();
    await interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () => {
      recordActivityCost(recordId, {
        costUsd: 0,
        timing: { contextMs: 2100, agentLoopMs: 176_000, deliverMs: 4300 },
      });
      return Promise.resolve('done');
    });
    expect(emitter.events.at(-1)?.payload).toMatchObject({
      timing: { contextMs: 2100, agentLoopMs: 176_000, deliverMs: 4300 },
    });
  });

  it('an activity with no model behind it reports no cost fields at all', async () => {
    const { emitter, interceptor } = harness();
    await interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () =>
      Promise.resolve('done'),
    );
    const finished = emitter.events.at(-1) as { payload: Record<string, unknown> };
    expect(finished.payload['costUsd']).toBeUndefined();
    expect(finished.payload['tokensInput']).toBeUndefined();
    // The bracket itself is unaffected.
    expect(finished.payload['status']).toBe('ok');
  });

  it('carries an unpriced run as null — billed, amount unknown — not as zero', async () => {
    const { emitter, interceptor } = harness();
    await interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () => {
      recordActivityCost(recordId, { tokensInput: 10, tokensOutput: 2, costUsd: null });
      return Promise.resolve('done');
    });
    const finished = emitter.events.at(-1) as { payload: Record<string, unknown> };
    expect(finished.payload['costUsd']).toBeNull();
    expect(finished.payload['costUsd']).not.toBe(0);
  });

  it('a failed attempt still reports what it burned before it threw', async () => {
    const { emitter, interceptor } = harness();
    await expect(
      interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () => {
        recordActivityCost(recordId, { tokensInput: 900, tokensOutput: 5, costUsd: 0.02 });
        return Promise.reject(new TypeError('boom'));
      }),
    ).rejects.toThrow('boom');
    expect(emitter.events.at(-1)).toMatchObject({
      type: 'activity.finished',
      payload: { status: 'failed', errorType: 'TypeError', costUsd: 0.02, tokensInput: 900 },
    });
  });

  it('the slate is consumed, so a retry cannot inherit the previous attempt s numbers', async () => {
    const first = harness();
    await first.interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () => {
      recordActivityCost(recordId, { tokensInput: 100, costUsd: 0.5 });
      return Promise.resolve('done');
    });
    expect(first.emitter.events.at(-1)).toMatchObject({ payload: { costUsd: 0.5 } });

    // Attempt 2 writes nothing (say the step short-circuited before any model).
    const second = harness({ attempt: 2 });
    await second.interceptor.execute({ args: [EXECUTE_INPUT], headers: {} }, () =>
      Promise.resolve('done'),
    );
    const finished = second.emitter.events.at(-1) as { payload: Record<string, unknown> };
    expect(finished.payload['costUsd']).toBeUndefined();
  });
});

it('audits the exact workflow preallocated record while it is running', async () => {
  const recordId = 'b4abf44c-7164-42ba-86b9-a7fe0950d87c';
  const { emitter, interceptor } = harness({ activityType: 'executeActivityFn' });
  await interceptor.execute({ args: [{ ...EXECUTE_INPUT, recordId }], headers: {} }, () =>
    Promise.resolve('done'),
  );
  expect(emitter.events.map((event) => event.subject.activityRecordId)).toEqual([
    recordId,
    recordId,
  ]);
});
