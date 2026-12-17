// The sender of a turn (_plans/mvp-rework/12-authorize-by-permissions.md, A3): `ConversationCallers`
// answers whose turn a session runs — set when the harness CONSUMES a message, never at send. Over
// the base conversation and a host whose queue is consumed by hand (as a harness takes the next
// prompt): overlapping and queued messages from two people, a message held while questions are
// open and flushed once answered, a parked conversation re-opened by a second person's message, and
// the fallback after a restart (the latest delivered sender in the transcript, else the opener).
// Each harness's own consumption point is pinned in its spec (`agent-session.spec.ts` for Claude's
// pull from `inbound`, a `now` steer included; `acp-session.spec.ts` for ACP's next prompt).

import type { SessionEventBody } from '@rogo/api-schemas';
import pino from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { ConversationService } from '../../../src/agent-execution/core/conversations/ConversationService.js';
import {
  InMemoryConversationCallers,
  latestDeliveredSender,
} from '../../../src/agent-execution/core/conversations/callers.js';
import { plainPurpose } from '../../../src/agent-execution/core/conversations/purposes/plain.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import {
  type ConversationPurpose,
  registerConversationPurpose,
  resetConversationPurposes,
} from '../../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import type {
  FeatureParkHandler,
  OpenHostedSessionInput,
  SessionHost,
} from '../../../src/agent-execution/core/ports/SessionHost.port.js';
import type {
  OwnerAnswerItem,
  SessionEvent,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const ADA = 'auth0|ada';
const BOB = 'auth0|bob';
const PREFIX = 'shared';

// A host whose sends wait in a queue until the "harness" consumes them, telling each one's sender
// as a real harness does (`onMessageConsumed` → `ConversationCallers.consumed`).
class QueueHost implements SessionHost {
  readonly live = new Set<string>();
  readonly queued: { key: string; text: string; by?: string }[] = [];
  readonly opened: string[] = [];
  private seq = 0;

  constructor(
    private readonly log: FakeAgentSessionLog,
    private readonly callers: InMemoryConversationCallers,
  ) {}

  consumeNext(): string | undefined {
    const next = this.queued.shift();
    if (next?.by !== undefined) this.callers.consumed(next.key, next.by);
    return next?.text;
  }

  open(input: OpenHostedSessionInput): Promise<{ sessionId: string; resumed: boolean }> {
    this.live.add(input.key);
    this.opened.push(input.params.initialPrompt);
    return Promise.resolve({ sessionId: 's-1', resumed: false });
  }

  send(
    key: string,
    text: string,
    opts: { priority?: 'now' | 'next'; queue?: boolean; by?: string } = {},
  ): Promise<'sent' | 'parked'> {
    if (!this.live.has(key)) return Promise.resolve('parked');
    this.queued.push({ key, text, ...(opts.by !== undefined && { by: opts.by }) });
    return Promise.resolve('sent');
  }

  answer(key: string): Promise<'delivered' | 'parked'> {
    return Promise.resolve(this.live.has(key) ? 'delivered' : 'parked');
  }

  async emit(key: string, event: SessionEventBody): Promise<void> {
    this.seq += 1;
    await this.log.append(key, {
      ...event,
      id: `e-${String(this.seq)}`,
      turnId: 't-1',
      ts: new Date().toISOString(),
    });
  }

  interrupt(): Promise<void> {
    return Promise.resolve();
  }
  close(key: string): Promise<void> {
    this.live.delete(key);
    return Promise.resolve();
  }
  forget(): Promise<void> {
    return Promise.resolve();
  }
  isOpen(key: string): boolean {
    return this.live.has(key);
  }
  onParked(_feature: string, _handler: FeatureParkHandler): void {
    // not under test
  }
}

let rowSeq = 0;

// A person's row as the transcript keeps it: a message (held or not) or an answer.
function row(kind: 'owner.text' | 'owner.answer', by?: string, held = false): SessionEvent {
  rowSeq += 1;
  return {
    kind,
    actor: 'owner',
    id: `r-${String(rowSeq)}`,
    turnId: 't-1',
    ts: new Date().toISOString(),
    ...(kind === 'owner.text'
      ? { text: 'x', ...(held && { held: { reason: 'questions', batchRefId: 'b-1' } }) }
      : { questionBatchId: 'b-1', answers: [{ questionId: 'q1', text: 'y' }], partial: false }),
    ...(by !== undefined && { by }),
  } as SessionEvent;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

describe('the sender of a turn (12 A3)', () => {
  let log: FakeAgentSessionLog;
  let store: FakeConversationStore;
  let callers: InMemoryConversationCallers;
  let host: QueueHost;
  let base: ConversationService;
  let id: string;
  let key: string;

  beforeEach(async () => {
    resetConversationPurposes();
    log = new FakeAgentSessionLog(createInMemoryStore());
    store = new FakeConversationStore();
    callers = new InMemoryConversationCallers(() => log);
    host = new QueueHost(log, callers);
    base = new ConversationService({
      host: () => host,
      log: () => log,
      store: () => store,
      logger: pino({ level: 'silent' }),
      callers: () => callers,
    });
    // A room both people may write in (today's rule for intake, the CR step, the retro).
    const purpose: ConversationPurpose = {
      id: 'shared_chat',
      keyPrefix: PREFIX,
      find: async (convId) => {
        const row = await store.get(convId);
        return row === null ? null : base.viewOfRecord(row);
      },
      access: { open: 'any', read: 'any', write: 'any', join: 'any', others: null },
      turnText: (_conv, input) => Promise.resolve(input.text),
      reopen: async (conv, firstMessage) => {
        await host.open({
          key: conv.sessionKey,
          owner: { kind: 'feature', feature: PREFIX, id: conv.id, customerId: 'c-1' },
          harness: 'claude_code',
          params: { initialPrompt: firstMessage } as OpenHostedSessionInput['params'],
          maxBudgetUsd: null,
          agentId: null,
        });
      },
    };
    registerConversationPurpose(purpose);
    registerConversationPurpose(plainPurpose);
    id = crypto.randomUUID();
    key = `${PREFIX}:${id}`;
    await store.create({
      id,
      purpose: 'shared_chat',
      type: 'note',
      ref: null,
      customerId: 'c-1',
      openedBy: ADA,
      activityType: null,
      agentId: null,
      sessionKey: key,
    });
  });

  it('two people’s queued messages: each turn is its own sender’s, from when it is consumed', async () => {
    host.live.add(key);
    await base.deliver(key, { text: 'Ada asks', by: ADA, priority: 'next' });
    await base.deliver(key, { text: 'Bob asks', by: BOB, priority: 'next' });
    // Sent, waiting behind the turn in flight: nobody's turn has started from them.
    expect(callers.current(key)).toBeNull();
    expect(host.consumeNext()).toBe('Ada asks');
    expect(callers.current(key)).toBe(ADA);
    // Bob sent while Ada's turn still ran: Ada's turn keeps Ada's grants until Bob's starts.
    expect(host.consumeNext()).toBe('Bob asks');
    expect(callers.current(key)).toBe(BOB);
  });

  it('a held message is no sender until it is flushed; the answerer’s turn is theirs', async () => {
    host.live.add(key);
    await log.append(key, {
      kind: 'agent.questions',
      actor: 'agent',
      id: 'q-1',
      turnId: 't-1',
      ts: new Date().toISOString(),
      refId: 'b-1',
      questions: [{ id: 'q1', question: 'Which table?' }],
      status: 'asked',
    });
    expect(await base.deliver(key, { text: 'Bob, while asked', by: BOB })).toBe('held');
    expect(host.queued).toEqual([]);
    expect(callers.current(key)).toBeNull();

    const answers: OwnerAnswerItem[] = [{ questionId: 'q1', text: 'The ledger.' }];
    expect(await base.answer(key, 'b-1', answers, ADA)).toBe('delivered');
    // The waiting tool takes the answer at once: Ada's turn.
    expect(callers.current(key)).toBe(ADA);
    // Bob's held message goes queued behind it, carrying Bob.
    expect(host.queued).toEqual([{ key, text: 'Bob, while asked', by: BOB }]);
    host.consumeNext();
    expect(callers.current(key)).toBe(BOB);
  });

  it('a parked conversation re-opened by a second person’s message: the opening turn is theirs', async () => {
    expect(await base.deliver(key, { text: 'Bob wakes it', by: BOB })).toBe('reopening');
    await settle();
    expect(host.opened).toEqual(['Bob wakes it']);
    expect(callers.current(key)).toBe(BOB);
  });

  describe('after a restart (`restore`)', () => {
    it('the latest delivered person, never a held message or a System', async () => {
      await log.append(key, row('owner.text', ADA));
      await log.append(key, row('owner.text', BOB, true));
      await log.append(key, row('owner.text', 'system:dispatcher'));
      expect(await callers.restore(key, null)).toBe(ADA);
      expect(callers.current(key)).toBe(ADA);
      await log.append(key, row('owner.answer', BOB));
      expect(await callers.restore(key, null)).toBe(BOB);
    });

    it('old rows without `by` fall back to the opener; none at all is nobody', async () => {
      await log.append(key, row('owner.text'));
      expect(await callers.restore(key, ADA)).toBe(ADA);
      expect(await callers.restore(key, null)).toBeNull();
      expect(callers.current(key)).toBeNull();
      // An opener that is not a person (a System's run conversation) is nobody too.
      expect(await callers.restore(key, 'system:ops')).toBeNull();
    });

    it('reads the transcript in order', () => {
      expect(latestDeliveredSender([row('owner.text', ADA), row('owner.text', BOB)])).toBe(BOB);
      expect(latestDeliveredSender([])).toBeNull();
    });
  });
});
