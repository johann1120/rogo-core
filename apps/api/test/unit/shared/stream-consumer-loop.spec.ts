// `StreamConsumerLoop` (_plans/failure-logging-and-diagnosis.md 0.3 and 5.1): how it reads and acks
// — acked when handled, left pending when not, the loop carrying on — and, on a workflow-event
// stream (`rogo:events`, read with `identifyWorkflowEvent`), that the handler runs inside the
// event's correlation and a failure names the event: type, eventId, changeRequestId and the
// event's correlationId on `consumer.process.failed`; a CR-less stream (`rogo:work-signals`) logs
// the failure without them; a parse failure, before any identity exists, still logs and names the
// missing field.

import type { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import {
  parseWorkSignal,
  type WorkSignalMessage,
} from '../../../src/dispatch/infrastructure/events/RedisWorkSignal.js';
import {
  decodeEventEnvelope,
  encodeEventEnvelope,
} from '../../../src/shared/core/domain/workflow-event-log.js';
import {
  identifyWorkflowEvent,
  parseWorkflowEvent,
} from '../../../src/shared/infrastructure/events/parseWorkflowEvent.js';
import {
  StreamConsumerLoop,
  type StreamReader,
} from '../../../src/shared/infrastructure/events/StreamConsumerLoop.js';

// The fake logger reads the correlation frame the way the real `getLogger` binds it, so a line
// carries `correlationId` only when it was written inside the event's frame.
const { logs, loggerFor } = vi.hoisted(() => {
  const logs: { level: string; obj: Record<string, unknown>; msg: string }[] = [];
  const loggerFor = (bound: Record<string, unknown>) => {
    const at =
      (level: string) =>
      (obj: Record<string, unknown>, msg: string): void => {
        logs.push({ level, obj: { ...bound, ...obj }, msg });
      };
    return { info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') };
  };
  return { logs, loggerFor };
});
vi.mock('../../../src/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/logger.js')>();
  return {
    ...actual,
    getLogger: () => {
      const ctx = actual.correlationStore.getStore();
      return loggerFor(ctx === undefined ? {} : { correlationId: ctx.correlationId });
    },
  };
});

type Reply = [string, [string, string[]][]][] | null;

function fakeRedis(script: Reply[]) {
  const acks: unknown[][] = [];
  const client = {
    xreadgroup: () => {
      const next = script.shift();
      if (next !== undefined) return Promise.resolve(next);
      return new Promise((r) =>
        setImmediate(() => {
          r(null);
        }),
      );
    },
    xack: (...args: unknown[]) => {
      acks.push(args);
      return Promise.resolve(1);
    },
  } as unknown as Redis;
  return { client, acks };
}

const GROUP = 'rogo-test';
let loop: StreamConsumerLoop<unknown> | null = null;

beforeEach(() => {
  logs.length = 0;
});

afterEach(async () => {
  await loop?.stop();
  loop = null;
});

async function run<T>(
  stream: string,
  entries: [id: string, fields: string[]][],
  reader: StreamReader<T>,
  until: (acks: unknown[][]) => boolean,
): Promise<unknown[][]> {
  const redis = fakeRedis([[[stream, entries]]]);
  const l = new StreamConsumerLoop<T>(redis.client, stream, GROUP, 'consumer-1', reader, {
    blockMs: 5000,
    count: 10,
  });
  loop = l;
  l.start();
  await vi.waitFor(
    () => {
      expect(until(redis.acks)).toBe(true);
    },
    { timeout: 3000 },
  );
  await l.stop();
  return redis.acks;
}

function eventFields(over: Partial<WorkflowEvent> = {}): string[] {
  return decodeEventEnvelope(
    encodeEventEnvelope({
      type: 'cr.activity.completed',
      correlationId: 'corr-1',
      changeRequestId: 'cr-1',
      occurredAt: '2026-10-26T00:00:00.000Z',
      data: {},
      eventId: 'evt-1',
      ...over,
    }),
  );
}

describe('5.1 — StreamConsumerLoop on a workflow-event stream', () => {
  it("runs the handler inside the event's correlation", async () => {
    const seen: (string | undefined)[] = [];
    const { correlationStore } = await import('../../../src/logger.js');
    await run(
      'rogo:events',
      [['1-0', eventFields()]],
      {
        parse: parseWorkflowEvent,
        identify: identifyWorkflowEvent,
        consumer: {
          consume: () => {
            seen.push(correlationStore.getStore()?.correlationId);
            return Promise.resolve();
          },
        },
      },
      (acks) => acks.length > 0,
    );
    expect(seen).toEqual(['corr-1']);
  });

  it("a throwing handler's line carries type, eventId, changeRequestId and the event's correlationId; the message stays pending", async () => {
    const acks = await run(
      'rogo:events',
      [
        ['1-0', eventFields()],
        ['2-0', eventFields({ correlationId: 'corr-2', eventId: 'evt-2' })],
      ],
      {
        parse: parseWorkflowEvent,
        identify: identifyWorkflowEvent,
        consumer: {
          consume: (event: WorkflowEvent) =>
            event.eventId === 'evt-1' ? Promise.reject(new Error('db down')) : Promise.resolve(),
        },
      },
      (a) => a.length > 0,
    );
    expect(acks.map((a) => a[2])).toEqual(['2-0']);
    expect(logs.filter((l) => l.level === 'error')).toEqual([
      {
        level: 'error',
        obj: {
          correlationId: 'corr-1',
          type: 'cr.activity.completed',
          eventId: 'evt-1',
          changeRequestId: 'cr-1',
          messageId: '1-0',
          group: GROUP,
          stream: 'rogo:events',
          pending: true,
          err: new Error('db down'),
        },
        msg: 'consumer.process.failed',
      },
    ]);
  });

  it('a parse failure logs before any identity exists, naming the missing field', async () => {
    const broken = eventFields();
    const at = broken.indexOf('changeRequestId');
    broken.splice(at, 2);
    const acks = await run(
      'rogo:events',
      [
        ['1-0', broken],
        ['2-0', eventFields()],
      ],
      {
        parse: parseWorkflowEvent,
        identify: identifyWorkflowEvent,
        consumer: { consume: () => Promise.resolve() },
      },
      (a) => a.length > 0,
    );
    expect(acks.map((a) => a[2])).toEqual(['2-0']);
    const errors = logs.filter((l) => l.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.msg).toBe('consumer.parse.failed');
    expect(errors[0]?.obj).toMatchObject({
      messageId: '1-0',
      group: GROUP,
      stream: 'rogo:events',
      pending: true,
    });
    expect(errors[0]?.obj).not.toHaveProperty('correlationId');
    const err = errors[0]?.obj['err'];
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('changeRequestId');
    expect((err as Error).message).toContain('type=cr.activity.completed');
    expect((err as Error).message).toContain('eventId=evt-1');
  });

  it('malformed data is still delivered, with a warn naming the field and the event', () => {
    const fields = eventFields();
    fields[fields.indexOf('data') + 1] = '{not json';
    const event = parseWorkflowEvent(fields);
    expect(event.data).toEqual({});
    expect(logs).toContainEqual({
      level: 'warn',
      obj: expect.objectContaining({
        field: 'data',
        type: 'cr.activity.completed',
        changeRequestId: 'cr-1',
        correlationId: 'corr-1',
        eventId: 'evt-1',
      }) as Record<string, unknown>,
      msg: 'workflow_event.field.malformed',
    });
  });
});

const signal = (id: string) => ['customerId', 'cust-1', 'type', 'work_item', 'id', id];

describe('5.1 — StreamConsumerLoop on a CR-less stream', () => {
  it('a throwing handler logs without a correlation or an event identity, and the message stays pending', async () => {
    const acks = await run<WorkSignalMessage>(
      'rogo:work-signals',
      [
        ['1-0', signal('wi-bad')],
        ['2-0', signal('wi-ok')],
      ],
      {
        parse: parseWorkSignal,
        consumer: {
          consume: (message) =>
            message.subject.id === 'wi-bad'
              ? Promise.reject(new Error('socket gone'))
              : Promise.resolve(),
        },
      },
      (a) => a.length > 0,
    );
    expect(acks.map((a) => a[2])).toEqual(['2-0']);
    expect(logs.filter((l) => l.level === 'error')).toEqual([
      {
        level: 'error',
        obj: {
          messageId: '1-0',
          group: GROUP,
          stream: 'rogo:work-signals',
          pending: true,
          err: new Error('socket gone'),
        },
        msg: 'consumer.process.failed',
      },
    ]);
  });
});

// ── reading and acking, on a plain string reader ──────────────────────────────────────────────

// A Redis with only xreadgroup and xack. Each xreadgroup takes the next scripted reply (or
// throws it when it is an Error); once the script is spent it answers null on the next tick,
// as an empty BLOCK would.
function scriptedRedis(script: (Reply | Error)[]) {
  const reads: unknown[][] = [];
  const acks: unknown[][] = [];
  const client = {
    xreadgroup: (...args: unknown[]) => {
      reads.push(args);
      const next = script.shift();
      if (next instanceof Error) return Promise.reject(next);
      if (next !== undefined) return Promise.resolve(next);
      return new Promise((r) =>
        setImmediate(() => {
          r(null);
        }),
      );
    },
    xack: (...args: unknown[]) => {
      acks.push(args);
      return Promise.resolve(1);
    },
  } as unknown as Redis;
  return { client, reads, acks };
}

const STREAM = 'rogo:events';

function batch(...messages: [id: string, body: string][]): Reply {
  return [[STREAM, messages.map(([id, body]) => [id, ['data', body]] as [string, string[]])]];
}

// A reader whose parse returns the `data` field; bodies starting `bad-parse` throw in parse,
// `skip` parses to null, `bad-handle` throw in the handler.
function reader() {
  const consumed: string[] = [];
  const r: StreamReader<string> = {
    parse(fields) {
      const body = fields[1] ?? '';
      if (body.startsWith('bad-parse')) throw new Error(`cannot parse ${body}`);
      if (body === 'skip') return null;
      return body;
    },
    consumer: {
      consume(message) {
        consumed.push(message);
        if (message.startsWith('bad-handle'))
          return Promise.reject(new Error(`handler: ${message}`));
        return Promise.resolve();
      },
    },
  };
  return { r, consumed };
}

async function runScript(
  script: (Reply | Error)[],
  until: (acks: unknown[][], reads: unknown[][]) => boolean,
) {
  const redis = scriptedRedis(script);
  const { r, consumed } = reader();
  loop = new StreamConsumerLoop(redis.client, STREAM, GROUP, 'consumer-1', r, {
    blockMs: 5000,
    count: 10,
  });
  loop.start();
  await vi.waitFor(
    () => {
      expect(until(redis.acks, redis.reads)).toBe(true);
    },
    { timeout: 3000 },
  );
  await loop.stop();
  return { ...redis, consumed };
}

const ackedIds = (acks: unknown[][]) => acks.map((a) => a[2]);

describe('baseline 0.3 — StreamConsumerLoop read', () => {
  it('reads with XREADGROUP GROUP <group> <consumer> COUNT BLOCK STREAMS <key> >', async () => {
    const { reads } = await runScript([], (_a, reads) => reads.length > 0);
    expect(reads[0]).toEqual([
      'GROUP',
      GROUP,
      'consumer-1',
      'COUNT',
      '10',
      'BLOCK',
      '5000',
      'STREAMS',
      STREAM,
      '>',
    ]);
  });

  // Changed by 7.3 (was TODAY: `{ group, error: <message> }`): the Error goes under `err`.
  it('a failed read logs consumer.read.failed at warn and reads again', async () => {
    const { consumed, acks } = await runScript(
      [new Error('ECONNRESET'), batch(['1-0', 'a'])],
      (acks) => acks.length > 0,
    );
    expect(logs).toContainEqual({
      level: 'warn',
      obj: { group: GROUP, err: expect.objectContaining({ message: 'ECONNRESET' }) },
      msg: 'consumer.read.failed',
    });
    expect(consumed).toEqual(['a']);
    expect(ackedIds(acks)).toEqual(['1-0']);
  });
});

describe('baseline 0.3 — StreamConsumerLoop ack / pending', () => {
  it('a handled message is acked on its stream and group, after the handler', async () => {
    const { acks, consumed } = await runScript([batch(['1-0', 'a'])], (acks) => acks.length > 0);
    expect(consumed).toEqual(['a']);
    expect(acks).toEqual([[STREAM, GROUP, '1-0']]);
    expect(logs.filter((l) => l.level === 'error')).toEqual([]);
  });

  it('an entry that parses to null is acked without calling the handler', async () => {
    const { acks, consumed } = await runScript([batch(['1-0', 'skip'])], (acks) => acks.length > 0);
    expect(consumed).toEqual([]);
    expect(ackedIds(acks)).toEqual(['1-0']);
  });

  it('a throwing handler leaves the message un-acked (pending) and the loop carries on', async () => {
    const { acks, consumed } = await runScript(
      [batch(['1-0', 'bad-handle-1'], ['2-0', 'b']), batch(['3-0', 'c'])],
      (acks) => acks.length >= 2,
    );
    expect(consumed).toEqual(['bad-handle-1', 'b', 'c']);
    expect(ackedIds(acks)).toEqual(['2-0', '3-0']);
  });

  it('messages are processed one at a time, in stream order', async () => {
    const redis = scriptedRedis([batch(['1-0', 'a'], ['2-0', 'b'])]);
    const events: string[] = [];
    let release: (() => void) | undefined;
    const r: StreamReader<string> = {
      parse: (fields) => fields[1] ?? null,
      consumer: {
        consume(message) {
          events.push(`start ${message}`);
          if (message === 'a') {
            return new Promise<void>((res) => {
              release = () => {
                events.push('end a');
                res();
              };
            });
          }
          events.push(`end ${message}`);
          return Promise.resolve();
        },
      },
    };
    loop = new StreamConsumerLoop(redis.client, STREAM, GROUP, 'consumer-1', r, {
      blockMs: 5000,
      count: 10,
    });
    loop.start();
    await vi.waitFor(() => {
      expect(events).toEqual(['start a']);
    });
    release?.();
    await vi.waitFor(() => {
      expect(redis.acks).toHaveLength(2);
    });
    expect(events).toEqual(['start a', 'end a', 'start b', 'end b']);
    expect(ackedIds(redis.acks)).toEqual(['1-0', '2-0']);
  });

  it('stop() waits for the in-flight message before it resolves', async () => {
    const redis = scriptedRedis([batch(['1-0', 'a'])]);
    let release: (() => void) | undefined;
    let started = false;
    const r: StreamReader<string> = {
      parse: (fields) => fields[1] ?? null,
      consumer: {
        consume: () =>
          new Promise<void>((res) => {
            started = true;
            release = res;
          }),
      },
    };
    const l = new StreamConsumerLoop(redis.client, STREAM, GROUP, 'consumer-1', r, {
      blockMs: 5000,
      count: 10,
    });
    l.start();
    await vi.waitFor(() => {
      expect(started).toBe(true);
    });
    let stopped = false;
    const stopping = l.stop().then(() => {
      stopped = true;
    });
    await new Promise((res) => setImmediate(res));
    expect(stopped).toBe(false);
    release?.();
    await stopping;
    expect(ackedIds(redis.acks)).toEqual(['1-0']);
  });
});
