// The activity side logs a failure before it rethrows it or turns it into a non-retryable
// ApplicationFailure (failure-logging-and-diagnosis 2.6): `withActivity`, `applyCrChangesFn` and
// `executeActivityFn`, each with the error itself under `err` and, where a CR id is known, the
// change request. The lines are read off the base logger's own stream.

import { ApplicationFailure, type Logger } from '@temporalio/common';
import { MockActivityEnvironment } from '@temporalio/testing';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CrProgressStaleError } from '../../../src/change-requests/core/domain/cr-store/apply-progress.js';
import { CrChangeRefusedError } from '../../../src/change-requests/core/domain/cr-store/document.js';
import type { IActivityExecutor } from '../../../src/change-requests/core/ports/ActivityExecutor.port.js';
import type { CrChangesWrite } from '../../../src/change-requests/core/ports/CrStateProjection.port.js';
import { createDraftState } from '../../../src/change-requests/core/state/index.js';
import { withActivity } from '../../../src/change-requests/infrastructure/temporal/activities/_correlation.js';
import { makeCrProgressFns } from '../../../src/change-requests/infrastructure/temporal/activities/cr-progress.js';
import { makeExecuteActivityFn } from '../../../src/change-requests/infrastructure/temporal/activities/execute-activity.js';
import { getLogger } from '../../../src/logger.js';
import { UnknownActivityError } from '../../../src/shared/core/domain/errors.js';
import { checkpointInput } from '../../_helpers/memory-progress.js';

type Line = Record<string, unknown>;

const base = getLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
let original: unknown;
let level: string;
let lines: Line[];

beforeEach(() => {
  lines = [];
  original = base[pino.symbols.streamSym];
  level = logger.level;
  logger.level = 'debug';
  base[pino.symbols.streamSym] = {
    write: (chunk: string) => {
      lines.push(JSON.parse(chunk) as Line);
    },
  };
});

afterEach(() => {
  base[pino.symbols.streamSym] = original;
  logger.level = level;
});

const named = (msg: string): Line[] => lines.filter((line) => line['msg'] === msg);
const errMessage = (line: Line | undefined): unknown =>
  (line?.['err'] as { message?: unknown } | undefined)?.message;

const noop = (): void => undefined;
const SILENT: Logger = { log: noop, trace: noop, debug: noop, info: noop, warn: noop, error: noop };

describe('withActivity logs before it rethrows', () => {
  it('a domain error: logged with itself, then non-retryable', async () => {
    await expect(
      withActivity('corr-1', () => Promise.reject(new UnknownActivityError('nope'))),
    ).rejects.toBeInstanceOf(ApplicationFailure);
    const [line] = named('activity.failed.non_retryable');
    expect(line).toMatchObject({ level: 'warn', correlationId: 'corr-1', nonRetryable: true });
    expect(String(errMessage(line))).toContain('nope');
  });

  it('any other error: logged, then rethrown unchanged', async () => {
    const plain = new Error('redis blip');
    await expect(withActivity('corr-2', () => Promise.reject(plain))).rejects.toBe(plain);
    const [line] = named('activity.failed');
    expect(line).toMatchObject({ level: 'warn', correlationId: 'corr-2' });
    expect(errMessage(line)).toBe('redis blip');
  });

  it('inside an activity, the line names it and its attempt', async () => {
    const env = new MockActivityEnvironment(
      { activityType: 'publishEventFn', attempt: 4 },
      { logger: SILENT },
    );
    await expect(
      env.run(() => withActivity('corr-3', () => Promise.reject(new Error('down')))),
    ).rejects.toThrow('down');
    expect(named('activity.failed')[0]).toMatchObject({
      activityType: 'publishEventFn',
      attempt: 4,
    });
  });

  it('a body that succeeds logs nothing', async () => {
    await expect(withActivity('corr-4', () => Promise.resolve(1))).resolves.toBe(1);
    expect(lines).toEqual([]);
  });
});

const PROJECTED_CR = '00000000-0000-4000-8000-000000000001';

function fn(applyChanges: () => Promise<CrChangesWrite>) {
  const progress = makeCrProgressFns({
    crStore: {} as never,
    crProjection: { applyChanges } as never,
    events: { publish: vi.fn() },
    crChanges: { bump: vi.fn() },
    changeRequests: {} as never,
  });
  return (input: { state: unknown; correlationId: string }) =>
    progress.applyCrChangesFn(
      checkpointInput(draft, { ...draft, seq: 1 }, { correlationId: input.correlationId }),
    );
}

const draft = createDraftState({ crId: PROJECTED_CR });

describe('applyCrChangesFn logs each refusal with the change request', () => {
  const crId = PROJECTED_CR;
  const state = draft;

  it('a conflict', async () => {
    const project = fn(() =>
      Promise.reject(new CrChangeRefusedError('progressAdvanced', 'identity conflict')),
    );
    await expect(project({ state, correlationId: 'c' })).rejects.toMatchObject({
      type: 'CrProjectionConflict',
      nonRetryable: true,
    });
    const [line] = named('cr.projection.conflict');
    expect(line).toMatchObject({ level: 'warn', changeRequestId: crId, nonRetryable: true });
    expect(errMessage(line)).toBe('progressAdvanced refused: identity conflict');
  });

  it('a stale checkpoint', async () => {
    const project = fn(() =>
      Promise.reject(
        new CrProgressStaleError('progressAdvanced', { generation: 0, seq: 2 }, 'behind'),
      ),
    );
    await expect(project({ state, correlationId: 'c' })).rejects.toMatchObject({
      type: 'CrProjectionStale',
    });
    expect(named('cr.projection.stale')[0]).toMatchObject({
      level: 'warn',
      changeRequestId: crId,
      nonRetryable: true,
    });
  });

  it('any other failure, retried', async () => {
    const project = fn(() => Promise.reject(new Error('database unavailable')));
    await expect(project({ state, correlationId: 'c' })).rejects.toThrow('database unavailable');
    const [line] = named('cr.projection.failed');
    expect(line).toMatchObject({ level: 'warn', changeRequestId: crId });
    expect(errMessage(line)).toBe('database unavailable');
  });
});

describe('executeActivityFn logs a failure before it rethrows it', () => {
  it('with the change request, the activity and the attempt', async () => {
    const env = new MockActivityEnvironment(
      {
        activityId: '7',
        attempt: 2,
        workflowExecution: {
          workflowId: 'cr-log-1',
          runId: '00000000-0000-0000-0000-000000000001',
        },
      },
      { logger: SILENT },
    );
    const executor: IActivityExecutor = {
      execute: () => Promise.reject(new Error('provider refused the request')),
    };
    await expect(
      env.run(makeExecuteActivityFn({ executor }), {
        correlationId: 'corr-1',
        activityType: 'code_review_l1',
        changeRequestId: 'cr-1',
      }),
    ).rejects.toThrow('provider refused the request');
    const [line] = named('activity.execute.failed');
    expect(line).toMatchObject({
      level: 'warn',
      changeRequestId: 'cr-1',
      activityType: 'code_review_l1',
      attempt: 2,
    });
    expect(line?.['activityRecordId']).toEqual(expect.any(String));
    expect(errMessage(line)).toBe('provider refused the request');
  });
});
