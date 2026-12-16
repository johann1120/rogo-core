// `safeHeartbeat` swallows only the "not inside an activity" case (failure-logging-and-diagnosis
// 2.6): outside an activity it is a silent no-op; a heartbeat that fails inside one is logged at
// warn with the error, and still does not throw — its callers are timers and agent callbacks.
// The activity is @temporalio/testing's MockActivityEnvironment, whose heartbeat is an event a
// listener can make throw; the lines are read off the base logger's own stream.

import type { Logger } from '@temporalio/common';
import { MockActivityEnvironment } from '@temporalio/testing';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getLogger } from '../../../src/logger.js';
import { safeHeartbeat } from '../../../src/shared/infrastructure/temporal/heartbeat.js';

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

const noop = (): void => undefined;
const SILENT: Logger = { log: noop, trace: noop, debug: noop, info: noop, warn: noop, error: noop };

describe('safeHeartbeat', () => {
  it('outside an activity: a no-op, nothing logged', () => {
    expect(() => {
      safeHeartbeat({ beat: 1 });
    }).not.toThrow();
    expect(lines).toEqual([]);
  });

  it('inside an activity: the beat reaches Temporal', async () => {
    const env = new MockActivityEnvironment({}, { logger: SILENT });
    const beats: unknown[] = [];
    env.on('heartbeat', (details: unknown) => beats.push(details));
    await env.run(() => {
      safeHeartbeat({ beat: 1 });
      return Promise.resolve();
    });
    expect(beats).toEqual([{ beat: 1 }]);
    expect(lines).toEqual([]);
  });

  it('a heartbeat that fails inside an activity is logged at warn, never swallowed silently', async () => {
    const env = new MockActivityEnvironment(
      { activityType: 'executeActivityFn', attempt: 3 },
      { logger: SILENT },
    );
    env.on('heartbeat', () => {
      throw new Error('details could not be serialized');
    });
    await env.run(() => {
      expect(() => {
        safeHeartbeat({ beat: 1 });
      }).not.toThrow();
      return Promise.resolve();
    });
    expect(lines).toHaveLength(1);
    const [line] = lines;
    expect(line).toMatchObject({
      level: 'warn',
      msg: 'activity.heartbeat.failed',
      activityType: 'executeActivityFn',
      attempt: 3,
    });
    expect((line?.['err'] as { message?: string } | undefined)?.message).toBe(
      'details could not be serialized',
    );
  });
});
