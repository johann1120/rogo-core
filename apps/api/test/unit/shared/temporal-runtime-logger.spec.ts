// The pino-backed Temporal runtime logger (_plans/failure-logging-and-diagnosis.md 2.3): level
// mapping, the change request derived from a `cr-<uuid>` workflow id, meta passed through as
// fields, an error under `err`. Installing it into the runtime is the sim spec's
// (test/sim/temporal-runtime-logger.sim.spec.ts) — the runtime is one per process.

import { Writable } from 'node:stream';

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { workflowIdFor } from '../../../src/change-requests/core/domain/workflow-id.js';
import {
  changeRequestIdOf,
  createTemporalRuntimeLogger,
} from '../../../src/shared/infrastructure/temporal/temporal-runtime-logger.js';

// A written line: any field, the ones the asserts read named.
interface Line {
  [key: string]: unknown;
  level?: unknown;
  msg?: unknown;
  taskQueue?: unknown;
  state?: unknown;
  err?: unknown;
}

const CR_ID = '3f2c9a1e-7b4d-4c8e-9a6f-1d2e3f4a5b6c';

function capture(): { lines: Line[]; target: () => pino.Logger } {
  const lines: Line[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      for (const line of chunk.toString().split('\n')) {
        if (line.trim() !== '') lines.push(JSON.parse(line) as Line);
      }
      done();
    },
  });
  const logger = pino(
    {
      level: 'trace',
      formatters: { level: (label) => ({ level: label }) },
      serializers: { err: pino.stdSerializers.errWithCause },
    },
    stream,
  );
  return { lines, target: () => logger };
}

describe('temporal runtime logger', () => {
  it.each([
    ['TRACE', 'trace'],
    ['DEBUG', 'debug'],
    ['INFO', 'info'],
    ['WARN', 'warn'],
    ['ERROR', 'error'],
  ] as const)('maps %s to pino %s, through log() and its own method', (level, pinoLevel) => {
    const { lines, target } = capture();
    const logger = createTemporalRuntimeLogger(target);
    logger.log(level, 'via log');
    const method = level.toLowerCase() as 'trace' | 'debug' | 'info' | 'warn' | 'error';
    // eslint-disable-next-line security/detect-object-injection -- `method` is one of the Logger's own level names
    logger[method]('via method');
    expect(lines.map((l) => [l.level, l.msg])).toEqual([
      [pinoLevel, 'via log'],
      [pinoLevel, 'via method'],
    ]);
  });

  it('passes the meta through as fields and drops symbol keys', () => {
    const { lines, target } = capture();
    // The fields object pino receives, as well as the line it writes.
    const seen: object[] = [];
    const spying = (): pino.Logger => {
      const logger = target();
      const warn = logger.warn.bind(logger);
      logger.warn = ((fields: object, message: string) => {
        seen.push(fields);
        warn(fields, message);
      }) as pino.LogFn;
      return logger;
    };
    createTemporalRuntimeLogger(spying).warn('Activity failed', {
      sdkComponent: 'activity',
      activityType: 'design_review',
      attempt: 3,
      taskQueue: 'rogo-v9',
      [Symbol.for('log_timestamp')]: 123n,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 'warn',
      msg: 'Activity failed',
      sdkComponent: 'activity',
      activityType: 'design_review',
      attempt: 3,
      taskQueue: 'rogo-v9',
    });
    expect(Object.getOwnPropertySymbols(seen[0] ?? {})).toEqual([]);
  });

  it('derives changeRequestId from a cr-<uuid> workflowId (TS side and wf.log)', () => {
    const { lines, target } = capture();
    createTemporalRuntimeLogger(target).error('workflow.failed', {
      sdkComponent: 'workflow',
      workflowId: workflowIdFor(CR_ID),
      runId: 'run-1',
      workflowType: 'crWorkflow',
    });
    expect(lines[0]).toMatchObject({
      changeRequestId: CR_ID,
      workflowId: `cr-${CR_ID}`,
      runId: 'run-1',
    });
  });

  it("derives changeRequestId from a core line's workflow_id", () => {
    const { lines, target } = capture();
    createTemporalRuntimeLogger(target).warn('Failing workflow task', {
      sdkComponent: 'core',
      workflow_id: `cr-${CR_ID}`,
      run_id: 'run-2',
    });
    expect(lines[0]).toMatchObject({ changeRequestId: CR_ID, sdkComponent: 'core' });
  });

  it('adds no changeRequestId for a workflow id that is not a change request', () => {
    expect(changeRequestIdOf('invariant-monitor')).toBeUndefined();
    expect(changeRequestIdOf('cr-not-a-uuid')).toBeUndefined();
    expect(changeRequestIdOf(42)).toBeUndefined();
    expect(changeRequestIdOf(`cr-${CR_ID}`)).toBe(CR_ID);

    const { lines, target } = capture();
    createTemporalRuntimeLogger(target).info('Worker state changed', {
      workflowId: 'analysis-1',
    });
    expect(lines[0]).not.toHaveProperty('changeRequestId');
  });

  it('keeps a changeRequestId the meta already carries', () => {
    const { lines, target } = capture();
    createTemporalRuntimeLogger(target).info('x', {
      changeRequestId: 'given',
      workflowId: `cr-${CR_ID}`,
    });
    expect(lines[0]).toMatchObject({ changeRequestId: 'given' });
  });

  it.each(['err', 'error', 'failure'])('logs an Error under %s as err', (key) => {
    const { lines, target } = capture();
    createTemporalRuntimeLogger(target).warn('Activity failed', {
      [key]: new Error('boom', { cause: new Error('root') }),
    });
    const [line = {}] = lines;
    expect(line.err).toMatchObject({ type: 'Error', message: expect.stringContaining('boom') });
    expect((line.err as { stack: string }).stack).toContain('boom');
    if (key !== 'err') expect(line).not.toHaveProperty(key);
  });

  it('leaves a non-Error failure field as it is', () => {
    const { lines, target } = capture();
    createTemporalRuntimeLogger(target).warn('Failing workflow task', {
      failure: 'Some(Failure { message: "x" })',
    });
    expect(lines[0]).toMatchObject({ failure: 'Some(Failure { message: "x" })' });
    expect(lines[0]).not.toHaveProperty('err');
  });
});
