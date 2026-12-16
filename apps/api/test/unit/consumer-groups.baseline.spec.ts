// BASELINE — the jev plan's Phase 0.8 (_plans/jev/jev-pilots-implementation.md): the consumer
// groups `setupConsumerGroups` creates today, each on its stream with its start id, and what a
// group that already exists (BUSYGROUP) does. This file must stay unchanged: a phase that needs it
// to change stops and says why.
//
// Additions are expected — Phase 4.2 adds `rogo-decisions` at `$` — and are covered by their own
// specs. So nothing here counts the calls: each of today's groups is found by name and must be
// created exactly once, with exactly these arguments, whatever else is created beside it.

import type { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';

import {
  setupConsumerGroup,
  setupConsumerGroups,
} from '../../src/shared/infrastructure/events/setupConsumerGroups.js';

// Today's groups: [stream, group, start id]. `$` sees only what is published after the group
// exists; `0` reads the stream from its start.
const TODAY: readonly (readonly [stream: string, group: string, startId: '$' | '0'])[] = [
  ['rogo:events', 'rogo-socketio', '$'],
  ['rogo:events', 'rogo-notifications', '$'],
  ['rogo:events', 'rogo-in-flight', '$'],
  ['rogo:work-signals', 'in-flight', '$'],
  ['rogo:events', 'rogo-dispatch', '$'],
  ['rogo:work-signals', 'dispatch', '$'],
  ['rogo:events', 'rogo-run-recorder', '0'],
  ['rogo:events', 'rogo-run-retrospectives', '$'],
  ['rogo:events', 'rogo-run-audit', '$'],
  ['rogo:events', 'rogo-bot-hooks', '$'],
  ['rogo:work-signals', 'rogo-work-signal-watch', '$'],
  ['rogo:events', 'rogo-work-signal-events', '$'],
];

// A client with only `xgroup`, recording every call; `answer` decides each call's outcome.
function fakeRedis(answer: (args: unknown[]) => Promise<unknown> = () => Promise.resolve('OK')) {
  const calls: unknown[][] = [];
  const client = {
    xgroup: (...args: unknown[]) => {
      calls.push(args);
      return answer(args);
    },
  } as unknown as Redis;
  return { client, calls };
}

// The calls that created `group` (the group name is `XGROUP CREATE`'s third argument).
function callsFor(calls: readonly unknown[][], group: string): unknown[][] {
  return calls.filter((args) => args[2] === group);
}

describe('baseline 0.8 — setupConsumerGroups', () => {
  it("creates each of today's groups exactly once, on its stream, at its start id, with MKSTREAM", async () => {
    const { client, calls } = fakeRedis();
    await setupConsumerGroups(client);
    for (const [stream, group, startId] of TODAY) {
      expect(callsFor(calls, group), group).toEqual([
        ['CREATE', stream, group, startId, 'MKSTREAM'],
      ]);
    }
  });

  it("a group that already exists (BUSYGROUP) is a no-op, and every one of today's groups is still attempted", async () => {
    const { client, calls } = fakeRedis((args) =>
      args[0] === 'DESTROY'
        ? Promise.resolve(0)
        : Promise.reject(new Error('BUSYGROUP Consumer Group name already exists')),
    );
    await expect(setupConsumerGroups(client)).resolves.toBeUndefined();
    for (const [stream, group, startId] of TODAY) {
      expect(callsFor(calls, group), group).toEqual([
        ['CREATE', stream, group, startId, 'MKSTREAM'],
      ]);
    }
  });

  it('leaves legacy retirement to the durable backlog importer', async () => {
    const { client, calls } = fakeRedis();
    await setupConsumerGroups(client);
    expect(calls.some((args) => args[0] === 'DESTROY')).toBe(false);
    expect(calls.some((args) => args[0] === 'CREATE' && args[2] === 'rogo-archiver')).toBe(false);
  });

  it('any other error stops the setup at that group and rejects with it', async () => {
    const failure = new Error('NOAUTH Authentication required.');
    const { client, calls } = fakeRedis(() => Promise.reject(failure));
    await expect(setupConsumerGroups(client)).rejects.toBe(failure);
    expect(calls).toHaveLength(1);
  });
});

describe('baseline 0.8 — setupConsumerGroup', () => {
  it('creates the group with its stream, at $ when no start id is given', async () => {
    const { client, calls } = fakeRedis();
    await setupConsumerGroup(client, 'rogo:events', 'some-group');
    await setupConsumerGroup(client, 'rogo:events', 'from-start', '0');
    expect(calls).toEqual([
      ['CREATE', 'rogo:events', 'some-group', '$', 'MKSTREAM'],
      ['CREATE', 'rogo:events', 'from-start', '0', 'MKSTREAM'],
    ]);
  });

  it('resolves on BUSYGROUP, whether the client rejects with an Error or with a bare message', async () => {
    const asError = fakeRedis(() =>
      Promise.reject(new Error('BUSYGROUP Consumer Group name already exists')),
    );
    await expect(
      setupConsumerGroup(asError.client, 'rogo:events', 'some-group'),
    ).resolves.toBeUndefined();
    const asString = fakeRedis(() =>
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the shape under test
      Promise.reject('BUSYGROUP Consumer Group name already exists'),
    );
    await expect(
      setupConsumerGroup(asString.client, 'rogo:events', 'some-group'),
    ).resolves.toBeUndefined();
  });

  it('rethrows anything else unchanged', async () => {
    const failure = new Error('ERR The XGROUP subcommand requires the key to exist.');
    const { client } = fakeRedis(() => Promise.reject(failure));
    await expect(setupConsumerGroup(client, 'rogo:events', 'some-group')).rejects.toBe(failure);
  });
});
