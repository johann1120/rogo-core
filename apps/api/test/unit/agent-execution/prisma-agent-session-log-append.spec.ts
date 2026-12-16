// One process's appends to one session key take turns (`PrismaAgentSessionLog.append`).
//
// The fake client models the race the real INSERT has: the statement reads MAX(seq) when it
// starts and writes its row a moment later, and a row already holding that seq is a primary-key
// collision (Prisma 7's raw-query shape, P2010 carrying SQLSTATE 23505). Left to race, a writer
// whose retries keep landing while another writer's insert is in flight loses all of them — a run
// conversation's `turn.owner` and a follow-up's echo were each lost that way on the e2e stack.

import type { PrismaClient } from '@prisma/client';
import type { SessionEventDraft } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { PrismaAgentSessionLog } from '../../../src/agent-execution/infrastructure/data/prisma/PrismaAgentSessionLog.js';

const KEY = 'run-analysis:11111111-1111-4111-8111-111111111111';

function draft(text: string): SessionEventDraft {
  return {
    id: `evt-${text}`,
    ts: new Date().toISOString(),
    turnId: 't0',
    kind: 'agent.text',
    actor: 'agent',
    refId: `ref-${text}`,
    text,
    state: 'done',
  };
}

function uniqueViolation(): Error {
  return Object.assign(
    new Error(
      'Raw query failed. Code: `23505`. Message: `duplicate key value violates unique constraint "agent_session_events_pkey"`',
    ),
    { code: 'P2010' },
  );
}

// A table of (key, seq) → text; each insert reads MAX at its start and writes after a tick.
function racyClient(opts: { failText?: string } = {}) {
  const rows = new Map<number, string>();
  let statements = 0;
  let collisions = 0;
  const client = {
    async $queryRaw(_strings: TemplateStringsArray, ...values: unknown[]) {
      statements += 1;
      const json = values.find((value) => typeof value === 'string' && value.startsWith('{'));
      const payload = JSON.parse(String(json)) as { text: string };
      if (payload.text === opts.failText) throw new Error('connection reset');
      const next = Math.max(0, ...rows.keys()) + 1;
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (rows.has(next)) {
        collisions += 1;
        throw uniqueViolation();
      }
      rows.set(next, payload.text);
      return [{ seq: next }];
    },
  };
  return {
    log: new PrismaAgentSessionLog(client as unknown as PrismaClient),
    rows,
    stats: () => ({ statements, collisions }),
  };
}

describe('PrismaAgentSessionLog.append — one writer at a time per key in a process', () => {
  it('takes concurrent appends to one key in arrival order, none colliding', async () => {
    const { log, rows, stats } = racyClient();
    const texts = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const events = await Promise.all(texts.map((text) => log.append(KEY, draft(text))));
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...rows.entries()].toSorted(([a], [b]) => a - b).map(([, text]) => text)).toEqual(
      texts,
    );
    expect(stats()).toEqual({ statements: 8, collisions: 0 });
  });

  it('does not let a failed append stop the next one', async () => {
    const { log, rows } = racyClient({ failText: 'bad' });
    const results = await Promise.allSettled([
      log.append(KEY, draft('first')),
      log.append(KEY, draft('bad')),
      log.append(KEY, draft('after')),
    ]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect([...rows.values()]).toEqual(['first', 'after']);
  });

  it('still retries a collision with a row it did not write (another process)', async () => {
    const { log, rows, stats } = racyClient();
    // Another process's row lands at seq 1 while this append is between its read and its write.
    setTimeout(() => rows.set(1, 'theirs'), 0);
    const pending = log.append(KEY, draft('ours'));
    const event = await pending;
    expect(event.seq).toBe(2);
    expect(stats()).toEqual({ statements: 2, collisions: 1 });
  });
});
