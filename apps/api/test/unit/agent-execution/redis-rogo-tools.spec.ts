import { setTimeout as sleep } from 'node:timers/promises';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type IRogoTools,
  RogoToolRefused,
  type RogoToolsRun,
} from '../../../src/agent-execution/core/ports/RogoTools.port.js';
import {
  RedisRogoToolsClient,
  serveRogoTools,
} from '../../../src/agent-execution/infrastructure/events/RedisRogoTools.js';

const RUN: RogoToolsRun = {
  runId: '00000000-0000-4000-8000-000000000001',
  changeRequestId: '00000000-0000-4000-8000-000000000002',
  customerId: null,
  readOnly: false,
};
const QUICK = { pickUpMs: 40, answerMs: 400, pollMs: 2 };

function memoryRedis() {
  const queue: string[] = [];
  const values = new Map<string, string>();
  return {
    queue,
    rpush: (_key: string, value: string) => Promise.resolve(queue.push(value)),
    lrem: (_key: string, _count: number, value: string) => {
      const at = queue.indexOf(value);
      if (at === -1) return Promise.resolve(0);
      queue.splice(at, 1);
      return Promise.resolve(1);
    },
    getdel: (key: string) => {
      const value = values.get(key) ?? null;
      values.delete(key);
      return Promise.resolve(value);
    },
    set: (key: string, value: string) => {
      values.set(key, value);
      return Promise.resolve('OK');
    },
    blpop: async (key: string) => {
      await sleep(1);
      const value = queue.shift();
      return value === undefined ? null : [key, value];
    },
    disconnect: vi.fn(),
  };
}

function toolsOf(call: IRogoTools['call']): IRogoTools {
  return {
    list: () => Promise.resolve([{ tool: 'rogo-cr.list_crs', effect: 'read', says: 'Lists.' }]),
    describe: (_run, names) =>
      Promise.resolve(names.map((tool) => ({ tool, effect: 'read', says: tool, input: {} }))),
    call,
  };
}

describe('the run tools over Redis', () => {
  let stop: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await stop?.();
    stop = undefined;
  });

  function linked(call: IRogoTools['call']) {
    const redis = memoryRedis();
    stop = serveRogoTools({
      tools: toolsOf(call),
      client: redis as never,
      blocking: redis as never,
      logger: pino({ level: 'silent' }),
    });
    return new RedisRogoToolsClient(redis as never, QUICK);
  }

  it('answers each ask with what the api’s tools answered', async () => {
    const call = vi.fn<IRogoTools['call']>().mockResolvedValue({ total: 2 });
    const client = linked(call);
    expect(await client.list(RUN)).toEqual([
      { tool: 'rogo-cr.list_crs', effect: 'read', says: 'Lists.' },
    ]);
    expect(await client.describe(RUN, ['a'])).toEqual([
      { tool: 'a', effect: 'read', says: 'a', input: {} },
    ]);
    expect(await client.call(RUN, 'rogo-cr.list_crs', { limit: 2 })).toEqual({ total: 2 });
    expect(call).toHaveBeenCalledExactlyOnceWith(RUN, 'rogo-cr.list_crs', { limit: 2 });
  });

  it('carries a refusal with its code, and hides what broke inside', async () => {
    const refused = linked(() => Promise.reject(new RogoToolRefused('NOT_FOUND', 'Not found.')));
    await expect(refused.call(RUN, 'x', {})).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Not found.',
    });
    await stop?.();
    const broken = linked(() => Promise.reject(new Error('password=hunter2')));
    await expect(broken.call(RUN, 'x', {})).rejects.toMatchObject({
      code: 'INTERNAL',
      message: 'The call failed inside Rogo.',
    });
  });

  it('a call no api takes is withdrawn, so it never runs later', async () => {
    const redis = memoryRedis();
    const client = new RedisRogoToolsClient(redis as never, QUICK);
    await expect(client.call(RUN, 'x', {})).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(redis.queue).toEqual([]);
  });

  it('a call whose asker is gone is not run', async () => {
    const redis = memoryRedis();
    const call = vi.fn<IRogoTools['call']>().mockResolvedValue(null);
    const envelope = {
      id: 'gone',
      startBy: Date.now() - 1,
      ask: { kind: 'call', run: RUN, tool: 'x', args: {} },
    };
    redis.queue.push(JSON.stringify(envelope));
    stop = serveRogoTools({
      tools: toolsOf(call),
      client: redis as never,
      blocking: redis as never,
      logger: pino({ level: 'silent' }),
    });
    await vi.waitFor(() => {
      expect(redis.queue).toEqual([]);
    });
    await stop();
    expect(call).not.toHaveBeenCalled();
  });

  it('a call taken and never answered says its effect is not known', async () => {
    const client = linked(() => sleep(1000));
    await expect(client.call(RUN, 'x', {})).rejects.toMatchObject({ code: 'NO_ANSWER' });
  });
});
