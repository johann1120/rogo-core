// The logger prints a failure under any key it is logged under (failure-logging-and-diagnosis
// 1.1), and `crLogger` binds the change request (1.3). The lines are read off the base logger's
// own stream, so this is what Alloy would scrape.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { crLogger, getLogger, runWithCorrelation } from '../../../src/logger.js';

type Line = Record<string, unknown>;

// Outside a correlation frame getLogger() is the base logger itself; a child made later copies
// its stream, so swapping the stream here captures every logger the spec builds after it.
const base = getLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
let original: unknown;
let level: string;
let lines: Line[];

beforeEach(() => {
  lines = [];
  original = base[pino.symbols.streamSym];
  // The suite runs at `fatal` (vitest.config.ts); children made inside a test inherit this.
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

describe('the logger prints errors', () => {
  it('under `error`: message, type, stack and the cause', () => {
    getLogger().error({ error: new Error('boom', { cause: new Error('root') }) }, 'it.failed');
    const error = lines[0]?.['error'] as Line;
    expect(error['message']).toBe('boom');
    expect(error['type']).toBe('Error');
    expect(error['stack']).toEqual(expect.stringContaining('Error: boom'));
    expect(error['cause']).toMatchObject({ type: 'Error', message: 'root' });
    expect((error['cause'] as Line)['stack']).toEqual(expect.stringContaining('Error: root'));
  });

  it('under `err` and `cause` the same way', () => {
    getLogger().warn({ err: new TypeError('bad'), cause: new RangeError('far') }, 'it.warned');
    expect((lines[0]?.['err'] as Line)['type']).toBe('TypeError');
    expect((lines[0]?.['err'] as Line)['message']).toBe('bad');
    expect((lines[0]?.['cause'] as Line)['type']).toBe('RangeError');
  });

  it('leaves a value that is not an error as it is', () => {
    getLogger().warn({ error: 'just text', cause: { code: 7 } }, 'it.warned');
    expect(lines[0]?.['error']).toBe('just text');
    expect(lines[0]?.['cause']).toEqual({ code: 7 });
  });
});

describe('crLogger', () => {
  it('binds the change request and the extra fields, inside the correlation frame', () => {
    runWithCorrelation('corr-1', () => {
      crLogger('cr-1', { activityType: 'plan' }).info({ step: 2 }, 'it.happened');
    });
    expect(lines[0]).toMatchObject({
      changeRequestId: 'cr-1',
      activityType: 'plan',
      correlationId: 'corr-1',
      step: 2,
      msg: 'it.happened',
    });
  });
});
