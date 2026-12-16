// The IAgentSessionLog port CONTRACT (`_plans/agent-session`, Phase A; keyed by session in
// _plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b): the durable, append-only
// transcript. What any log must do (formerly pinned on Postgres only, by
// hosted-sessions.prisma.e2e "PrismaAgentSessionLog keyed by session"):
//
//   - append stamps the key and the next seq: numbered from 1 per key, strictly increasing, and
//     another key numbers its own from 1
//   - readLatest returns the newest events oldest first; readSince those after a cursor
//   - readSince with a limit takes the oldest after the cursor, so a caller pages by passing the
//     last seq back
//
// Run against `FakeAgentSessionLog` in `pnpm check` (AgentSessionLog.fake.spec.ts).

import { randomUUID } from 'node:crypto';

import type { SessionEventDraft } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { featureSessionKey } from '../../src/agent-execution/core/domain/session-key.js';
import type { IAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';

export interface AgentSessionLogContractHarness {
  log: IAgentSessionLog;
  // Deletes the events of the keys a case made.
  forget?(keys: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

function note(text: string): SessionEventDraft {
  return {
    kind: 'system.note',
    actor: 'system',
    level: 'info',
    text,
    id: randomUUID(),
    turnId: 't0',
    ts: new Date().toISOString(),
  };
}

const seqs = (events: readonly { seq: number }[]) => events.map((event) => event.seq);

export function describeAgentSessionLogContract(
  name: string,
  make: () => Promise<AgentSessionLogContractHarness>,
): void {
  describe(`IAgentSessionLog contract — ${name}`, () => {
    let h: AgentSessionLogContractHarness;
    const keys: string[] = [];
    const key = (): string => {
      const value = featureSessionKey('spec-hosted', randomUUID());
      keys.push(value);
      return value;
    };

    beforeAll(async () => {
      h = await make();
    });
    afterAll(async () => {
      await h.forget?.(keys);
      await h.teardown?.();
    });

    it("appends a feature's events under its key, numbered from 1", async () => {
      const k = key();
      const first = await h.log.append(k, note('one'));
      const second = await h.log.append(k, note('two'));

      expect([first.seq, second.seq]).toEqual([1, 2]);
      expect(first.ticketId).toBe(k);
      expect(first).toMatchObject({ kind: 'system.note', text: 'one' });
      expect(seqs(await h.log.readLatest(k, 10))).toEqual([1, 2]);
      expect(seqs(await h.log.readLatest(k, 1))).toEqual([2]);
      expect(seqs(await h.log.readSince(k, 1))).toEqual([2]);

      // Another key numbers its own events from 1, and reads none of these.
      const other = key();
      expect((await h.log.append(other, note('elsewhere'))).seq).toBe(1);
      expect(seqs(await h.log.readSince(other, 0))).toEqual([1]);
      expect(await h.log.readLatest(key(), 10)).toEqual([]);
    });

    it('pages the transcript by seq: a limit takes the oldest after the cursor', async () => {
      const k = key();
      for (const text of ['one', 'two', 'three', 'four', 'five']) await h.log.append(k, note(text));

      const first = await h.log.readSince(k, 0, 2);
      expect(seqs(first)).toEqual([1, 2]);
      const next = await h.log.readSince(k, first.at(-1)?.seq ?? 0, 2);
      expect(seqs(next)).toEqual([3, 4]);
      expect(next.map((event) => (event.kind === 'system.note' ? event.text : null))).toEqual([
        'three',
        'four',
      ]);
      const last = await h.log.readSince(k, next.at(-1)?.seq ?? 0, 2);
      expect(seqs(last)).toEqual([5]);
      expect(await h.log.readSince(k, 5, 2)).toEqual([]);
    });
  });
}
