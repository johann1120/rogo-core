// The Dashboard's signal over Redis (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6b), against a stubbed client: what it appends, that it never throws, and
// the entry read back. The real stream and its `in-flight` group are proved on
// the e2e stack (test/e2e/dispatch/redis-work-signal.e2e.spec.ts).

import type { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';

import {
  parseWorkSignal,
  RedisWorkSignal,
  WORK_SIGNALS_STREAM,
} from '../../../src/dispatch/infrastructure/events/RedisWorkSignal.js';

function stubClient(fail?: Error) {
  const appended: unknown[][] = [];
  const client = {
    xadd: (...args: unknown[]) => {
      if (fail !== undefined) return Promise.reject(fail);
      appended.push(args);
      return Promise.resolve('1-0');
    },
  } as unknown as Redis;
  return { client, appended };
}

function recordingLog() {
  const warned: { fields: unknown; message: string }[] = [];
  return {
    warned,
    log: {
      warn: (fields: unknown, message: string) => {
        warned.push({ fields, message });
      },
    } as never,
  };
}

describe('RedisWorkSignal', () => {
  it('appends the customer and the subject to its own capped stream', async () => {
    const { client, appended } = stubClient();
    const { log } = recordingLog();
    await new RedisWorkSignal(client, log).changed('customer-1', { type: 'intake', id: 'i-1' });
    expect(appended).toEqual([
      [
        WORK_SIGNALS_STREAM,
        'MAXLEN',
        '~',
        '10000',
        '*',
        'customerId',
        'customer-1',
        'type',
        'intake',
        'id',
        'i-1',
      ],
    ]);
  });

  it('says a created subject, and reads it back', async () => {
    const { client, appended } = stubClient();
    const { log } = recordingLog();
    const signal = new RedisWorkSignal(client, log);
    await signal.changed('customer-1', { type: 'work_item', id: 'w-1' }, true);
    await signal.changed('customer-1', { type: 'work_item', id: 'w-1' });
    const [made, edited] = appended.map((entry) => parseWorkSignal(entry.slice(5) as string[]));
    expect(made).toEqual({
      customerId: 'customer-1',
      subject: { type: 'work_item', id: 'w-1' },
      created: true,
    });
    expect(edited?.created).toBe(false);
  });

  it('logs a failed append and never throws', async () => {
    const { client } = stubClient(new Error('connection refused'));
    const { log, warned } = recordingLog();
    await expect(
      new RedisWorkSignal(client, log).changed('customer-1', { type: 'work_item', id: 'w-1' }),
    ).resolves.toBeUndefined();
    expect(warned).toEqual([
      {
        message: 'work_signal.append_failed',
        fields: {
          customerId: 'customer-1',
          subject: { type: 'work_item', id: 'w-1' },
          err: expect.objectContaining({ message: 'connection refused' }),
        },
      },
    ]);
  });
});

describe('parseWorkSignal', () => {
  it('reads an entry back as the signal', () => {
    expect(parseWorkSignal(['customerId', 'c-1', 'type', 'work_item', 'id', 'w-1'])).toEqual({
      customerId: 'c-1',
      subject: { type: 'work_item', id: 'w-1' },
      created: false,
    });
  });

  it('answers null for an entry that is not a signal', () => {
    expect(parseWorkSignal(['customerId', 'c-1', 'type', 'fleet', 'id', 'w-1'])).toBeNull();
    expect(parseWorkSignal(['type', 'intake', 'id', 'i-1'])).toBeNull();
    expect(parseWorkSignal(['customerId', 'c-1', 'type', 'intake'])).toBeNull();
    expect(parseWorkSignal([])).toBeNull();
  });
});
