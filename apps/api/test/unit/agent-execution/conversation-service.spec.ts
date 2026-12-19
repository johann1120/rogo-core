// The base conversation's inbound path (_plans/mvp-rework/02-base-conversation.md, A2) over fakes:
// check, then echo, then delivery; one `owner.text` per message; a retried `localId` answered
// `duplicate` with the purpose's `accept` run once, also for two identical calls at once; `stored`
// echoes and sends nothing; a message typed while questions are open is held and flushed once,
// queued, when the batch closes (answered or skipped); answers to a parked session wait until the
// batch is complete, then one re-open carries them and the held message; `received` carries what
// the session waits on; a parked conversation re-opens in the background with later messages queued
// in order; an echo that fails sends nothing; a lease held elsewhere is "busy elsewhere" and the
// message goes with the next open, never counted as delivered.

import type { SessionEvent, SessionEventBody } from '@rogo/api-schemas';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { z } from 'zod';
import { ConversationService } from '../../../src/agent-execution/core/conversations/ConversationService.js';
import { plainPurpose } from '../../../src/agent-execution/core/conversations/purposes/plain.js';
import {
  openQuestionBatch,
  openQuestionBatches,
} from '../../../src/agent-execution/core/conversations/question-batch.js';
import {
  SessionBusyError,
  SessionCapReachedError,
} from '../../../src/agent-execution/core/domain/session-errors.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import { FakeConversationWorkspaces } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationWorkspaces.js';
import {
  type ConversationPurpose,
  purposeOfKey,
  registerConversationPurpose,
  resetConversationPurposes,
} from '../../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import {
  ConversationRefusedError,
  type ConversationView,
  type DeliverInput,
} from '../../../src/agent-execution/core/ports/Conversations.port.js';
import type { WorkspaceNeed } from '../../../src/agent-execution/core/ports/ConversationWorkspaces.port.js';
import type {
  EmitOptions,
  FeatureParkHandler,
  OpenHostedSessionInput,
  SessionHost,
} from '../../../src/agent-execution/core/ports/SessionHost.port.js';
import type { OwnerAnswerItem } from '../../../src/agent-execution/core/ports/session-tools.js';
import { getLogger } from '../../../src/logger.js';
import { currentRunIds } from '../../../src/run-context.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const ADA = 'auth0|ada';
const BOB = 'auth0|bob';
const PREFIX = 'test-chat';

// A session host over a real transcript: `emit` appends, `send` and `answer` reach a live key
// only, `open` makes a key live. A lease another instance holds is a `SessionBusyError` from open.
class TranscriptHost implements SessionHost {
  readonly live = new Set<string>();
  // What reached the session, with the priority it was sent at (02, A3: `send` forwards it).
  readonly sent: { key: string; text: string; priority?: 'now' | 'next' }[] = [];
  readonly answered: { key: string; callId: string; answers: OwnerAnswerItem[] }[] = [];
  readonly opened: string[] = [];
  readonly closed: string[] = [];
  failEmit = false;
  busyElsewhere = false;
  capReached = false;
  private turns = 0;

  constructor(readonly log: FakeAgentSessionLog) {}

  open(input: OpenHostedSessionInput): Promise<{ sessionId: string; resumed: boolean }> {
    if (this.busyElsewhere) {
      return Promise.reject(new SessionBusyError(input.key));
    }
    if (this.capReached) return Promise.reject(new SessionCapReachedError(10));
    this.live.add(input.key);
    this.opened.push(input.params.initialPrompt);
    return Promise.resolve({ sessionId: `s-${String(this.opened.length)}`, resumed: false });
  }

  send(
    key: string,
    text: string,
    opts: { priority?: 'now' | 'next'; queue?: boolean } = {},
  ): Promise<'sent' | 'parked'> {
    if (!this.live.has(key)) return Promise.resolve('parked');
    const priority = opts.priority ?? (opts.queue === true ? 'next' : undefined);
    this.sent.push({ key, text, ...(priority !== undefined && { priority }) });
    return Promise.resolve('sent');
  }

  answer(key: string, callId: string, answers: OwnerAnswerItem[]): Promise<'delivered' | 'parked'> {
    if (!this.live.has(key)) return Promise.resolve('parked');
    this.answered.push({ key, callId, answers });
    return Promise.resolve('delivered');
  }

  // Which emits opened a turn, by kind (02, A3: a delivered message opens its turn).
  readonly opensTurn: { kind: string; opens: boolean }[] = [];

  async emit(key: string, event: SessionEventBody, opts?: EmitOptions): Promise<void> {
    if (this.failEmit) throw new Error('the transcript is down');
    this.opensTurn.push({ kind: event.kind, opens: opts?.opensTurn === true });
    this.turns += 1;
    await this.log.append(key, {
      ...event,
      id: `e-${String(this.turns)}`,
      turnId: 't-1',
      ts: new Date().toISOString(),
    });
  }

  readonly interrupts: string[] = [];
  failInterrupt = false;

  interrupt(key: string): Promise<void> {
    if (this.failInterrupt) return Promise.reject(new Error('the harness did not stop'));
    this.interrupts.push(key);
    return Promise.resolve();
  }

  close(key: string): Promise<void> {
    this.closed.push(key);
    this.live.delete(key);
    return Promise.resolve();
  }

  forget(): Promise<void> {
    return Promise.resolve();
  }

  isOpen(key: string): boolean {
    return this.live.has(key);
  }

  readonly parkHandlers = new Map<string, FeatureParkHandler>();

  onParked(feature: string, handler: FeatureParkHandler): void {
    this.parkHandlers.set(feature, handler);
  }

  park(key: string): void {
    this.live.delete(key);
  }
}

// What the model asked, as the session puts it in the transcript.
async function ask(
  log: FakeAgentSessionLog,
  key: string,
  refId: string,
  ids: string[],
): Promise<void> {
  await log.append(key, {
    kind: 'agent.questions',
    actor: 'agent',
    id: `q-${refId}`,
    turnId: 't-1',
    ts: new Date().toISOString(),
    refId,
    questions: ids.map((id) => ({ id, question: `What about ${id}?` })),
    status: 'asked',
  });
  await log.append(key, {
    kind: 'session.status',
    actor: 'system',
    id: `w-${refId}`,
    turnId: 't-1',
    ts: new Date().toISOString(),
    status: 'waiting_owner',
    waitingOn: [{ kind: 'question', refId }],
  });
}

const contextSchema = z.object({ title: z.string() });

const keyOf = (id: string): string => `${PREFIX}:${id}`;

function message(text: string, over: Record<string, unknown> = {}): DeliverInput {
  return { text, by: ADA, context: { title: 'A note' }, ...over };
}

// What a purpose that reads code asks for (the workspace cases, 1.6).
const needs = (): Promise<readonly WorkspaceNeed[]> =>
  Promise.resolve([{ repositoryId: 'repo-a' }]);

describe('ConversationService', () => {
  let log: FakeAgentSessionLog;
  let host: TranscriptHost;
  let store: FakeConversationStore;
  let service: ConversationService;
  let accept: Mock<(conv: ConversationView, input: DeliverInput) => Promise<unknown>>;
  let reopenGate: Promise<void>;
  let releaseReopen: () => void;

  const events = async (key: string): Promise<SessionEvent[]> => log.readLatest(key, 1000);
  const kinds = async (key: string): Promise<string[]> =>
    (await events(key)).map((e) => (e.kind === 'session.status' ? `status:${e.status}` : e.kind));

  const statusOf = (key: string, value: 'thinking' | 'idle') =>
    log.append(key, {
      kind: 'session.status',
      actor: 'system',
      id: crypto.randomUUID(),
      turnId: 't-1',
      ts: new Date().toISOString(),
      status: value,
    });
  const stopsOf = async (key: string) =>
    (await events(key)).filter(
      (e) => e.kind === 'system.note' && e.key?.startsWith('turn.stopped:'),
    );

  function testPurpose(over: Partial<ConversationPurpose> = {}): ConversationPurpose {
    return {
      id: 'test_chat',
      keyPrefix: PREFIX,
      find: async (id) => {
        const row = await store.get(id);
        return row?.purpose === 'test_chat' ? service.viewOfRecord(row) : null;
      },
      access: {
        open: 'any',
        read: 'any',
        write: { opener: true },
        join: 'any',
        others: { code: 'NOT_OPENER', message: 'not yours' },
        notOpener: { code: 'NOT_OPENER', message: 'not yours' },
      },
      contextSchema,
      accept,
      turnText: (_conv, input) => Promise.resolve(`turn: ${input.text}`),
      reopen: async (conv, firstMessage) => {
        await reopenGate;
        await host.open({
          key: conv.sessionKey,
          owner: { kind: 'feature', feature: PREFIX, id: conv.id, customerId: 'c-1' },
          harness: 'claude_code',
          params: { initialPrompt: firstMessage } as OpenHostedSessionInput['params'],
          maxBudgetUsd: null,
          agentId: null,
        });
      },
      ...over,
    };
  }

  async function aConversation(): Promise<string> {
    const id = crypto.randomUUID();
    await store.create({
      id,
      purpose: 'test_chat',
      type: 'note',
      ref: { noteId: 'n1' },
      customerId: 'c-1',
      openedBy: ADA,
      activityType: 'target_chat',
      agentId: null,
      sessionKey: keyOf(id),
    });
    return id;
  }

  // A live conversation whose ref is `ref` (the frame cases, run-logging 9.3).
  async function withRef(ref: unknown): Promise<string> {
    const id = crypto.randomUUID();
    await store.create({
      id,
      purpose: 'test_chat',
      type: 'activity_record',
      ref,
      customerId: 'c-1',
      openedBy: ADA,
      activityType: 'target_chat',
      agentId: null,
      sessionKey: keyOf(id),
    });
    host.live.add(keyOf(id));
    return id;
  }

  // The background re-open has run and flushed.
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  beforeEach(() => {
    log = new FakeAgentSessionLog(createInMemoryStore());
    host = new TranscriptHost(log);
    store = new FakeConversationStore();
    accept = vi.fn((_conv: ConversationView, _input: DeliverInput) =>
      Promise.resolve<unknown>({ ok: true }),
    );
    reopenGate = Promise.resolve();
    releaseReopen = () => {
      // set per test
    };
    service = new ConversationService({
      host: () => host,
      log: () => log,
      store: () => store,
      logger: pino({ level: 'silent' }),
    });
    registerConversationPurpose(testPurpose());
    registerConversationPurpose(plainPurpose);
  });

  afterEach(() => {
    resetConversationPurposes();
  });

  describe('check, then echo, then delivery', () => {
    it('echoes one owner.text, writes received, then sends the purpose turn text', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      const outcome = await service.deliver(
        keyOf(id),
        message('Hello', { localId: 'l-1', attachmentIds: ['a-1'] }),
      );
      expect(outcome).toBe('sent');
      const written = await events(keyOf(id));
      expect(written.map((e) => e.kind)).toEqual(['owner.text', 'session.status']);
      expect(written[0]).toMatchObject({
        kind: 'owner.text',
        actor: 'owner',
        text: 'Hello',
        clientId: 'l-1',
        attachmentIds: ['a-1'],
        by: ADA,
      });
      expect(written[0]).not.toHaveProperty('held');
      expect(written[1]).toMatchObject({ status: 'received' });
      expect(host.sent).toEqual([{ key: keyOf(id), text: 'turn: Hello' }]);
      expect(accept).toHaveBeenCalledTimes(1);
    });

    it('queues on priority next, on queue: true, and on the purpose default', async () => {
      registerConversationPurpose(
        testPurpose({ id: 'queued_chat', keyPrefix: 'queued', defaultPriority: 'next' }),
      );
      const id = await aConversation();
      host.live.add(keyOf(id));
      await service.deliver(keyOf(id), message('a', { priority: 'next' }));
      await service.deliver(keyOf(id), message('b', { queue: true }));
      await service.deliver(keyOf(id), message('c', { priority: 'now' }));
      expect(host.sent.map((s) => [s.text, s.priority])).toEqual([
        ['turn: a', 'next'],
        ['turn: b', 'next'],
        ['turn: c', 'now'],
      ]);
      expect((await events(keyOf(id)))[0]).toMatchObject({ priority: 'next' });
    });

    it('refuses a person who may not write: no echo, nothing sent, accept never run', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      const refused = service.deliver(keyOf(id), message('Hi', { by: BOB }));
      await expect(refused).rejects.toBeInstanceOf(ConversationRefusedError);
      await expect(refused).rejects.toMatchObject({ code: 'NOT_OPENER', status: 403 });
      expect(await events(keyOf(id))).toEqual([]);
      expect(host.sent).toEqual([]);
      expect(accept).not.toHaveBeenCalled();
    });

    it('refuses a context the purpose cannot parse with 422 INVALID_CONTEXT, nothing echoed', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await expect(
        service.deliver(keyOf(id), message('Hi', { context: { title: 7 } })),
      ).rejects.toMatchObject({ code: 'INVALID_CONTEXT', status: 422 });
      expect(await events(keyOf(id))).toEqual([]);
      expect(host.sent).toEqual([]);
    });

    it('lets the purpose refusal through with its code, nothing echoed or sent', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      accept.mockRejectedValueOnce(new ConversationRefusedError('NO_AGENT', 'no assistant', 409));
      await expect(service.deliver(keyOf(id), message('Hi'))).rejects.toMatchObject({
        code: 'NO_AGENT',
      });
      expect(await events(keyOf(id))).toEqual([]);
      expect(host.sent).toEqual([]);
    });

    it('refuses a closed conversation with 409 CLOSED, and an unknown one with 404', async () => {
      const id = await aConversation();
      await store.close(id, new Date());
      await expect(service.deliver(keyOf(id), message('Hi'))).rejects.toMatchObject({
        code: 'CLOSED',
        status: 409,
      });
      await expect(service.deliver(keyOf('nope'), message('Hi'))).rejects.toMatchObject({
        code: 'NOT_FOUND',
        status: 404,
      });
      expect(await events(keyOf(id))).toEqual([]);
    });

    it('sends nothing when the echo fails: 503 ECHO_FAILED', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      host.failEmit = true;
      await expect(service.deliver(keyOf(id), message('Hi'))).rejects.toMatchObject({
        code: 'ECHO_FAILED',
        status: 503,
      });
      expect(host.sent).toEqual([]);
    });
  });

  describe('dedup', () => {
    it('answers a retried localId duplicate: one echo, one send, accept once', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      expect(await service.deliver(keyOf(id), message('Hi', { localId: 'l-1' }))).toBe('sent');
      expect(await service.deliver(keyOf(id), message('Hi', { localId: 'l-1' }))).toBe('duplicate');
      expect((await kinds(keyOf(id))).filter((k) => k === 'owner.text')).toHaveLength(1);
      expect(host.sent).toHaveLength(1);
      expect(accept).toHaveBeenCalledTimes(1);
    });

    it('answers two identical calls at once with one send', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      const outcomes = await Promise.all([
        service.deliver(keyOf(id), message('Hi', { localId: 'l-2' })),
        service.deliver(keyOf(id), message('Hi', { localId: 'l-2' })),
      ]);
      expect(outcomes.toSorted()).toEqual(['duplicate', 'sent']);
      expect((await kinds(keyOf(id))).filter((k) => k === 'owner.text')).toHaveLength(1);
      expect(host.sent).toHaveLength(1);
      expect(accept).toHaveBeenCalledTimes(1);
    });
  });

  it('echoes and keeps a stored message: no received, no send, no open', async () => {
    const id = await aConversation();
    accept.mockResolvedValueOnce('stored');
    expect(await service.deliver(keyOf(id), message('Kept'))).toBe('stored');
    expect(await kinds(keyOf(id))).toEqual(['owner.text']);
    expect(host.sent).toEqual([]);
    expect(host.opened).toEqual([]);
  });

  it('writes received with what the session waits on', async () => {
    const id = await aConversation();
    host.live.add(keyOf(id));
    await log.append(keyOf(id), {
      kind: 'session.status',
      actor: 'system',
      id: 'p-1',
      turnId: 't-1',
      ts: new Date().toISOString(),
      status: 'waiting_owner',
      waitingOn: [{ kind: 'permission', refId: 'perm-1' }],
    });
    await service.deliver(keyOf(id), message('Go on'));
    const received = (await events(keyOf(id))).findLast((e) => e.kind === 'session.status');
    expect(received).toMatchObject({
      status: 'received',
      waitingOn: [{ kind: 'permission', refId: 'perm-1' }],
    });
  });

  describe('held while questions are open', () => {
    it('holds a message typed while a batch is open: echoed held, nothing sent', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await ask(log, keyOf(id), 'b-1', ['q1', 'q2']);
      expect(await service.deliver(keyOf(id), message('Also this'))).toBe('held');
      const echoed = (await events(keyOf(id))).findLast((e) => e.kind === 'owner.text');
      expect(echoed).toMatchObject({ held: { reason: 'questions', batchRefId: 'b-1' } });
      expect(host.sent).toEqual([]);
      expect(await kinds(keyOf(id))).not.toContain('status:received');
      // Held: it opens no turn of its own; it goes in the turn the answers resume.
      expect(host.opensTurn.filter((e) => e.kind === 'owner.text')).toEqual([
        { kind: 'owner.text', opens: false },
      ]);
    });

    it('a delivered message opens its turn; an answer and the base statuses do not', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await service.deliver(keyOf(id), message('Hello'));
      await ask(log, keyOf(id), 'b-1', ['q1']);
      await service.answer(keyOf(id), 'b-1', [{ questionId: 'q1', text: 'yes' }], ADA);
      expect(host.opensTurn).toEqual([
        { kind: 'owner.text', opens: true },
        { kind: 'session.status', opens: false },
        { kind: 'owner.answer', opens: false },
      ]);
    });

    it('flushes the held message once, queued, when the second answer closes the batch', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await ask(log, keyOf(id), 'b-1', ['q1', 'q2']);
      await service.deliver(keyOf(id), message('Also this'));

      expect(await service.answer(keyOf(id), 'b-1', [{ questionId: 'q1', text: 'yes' }], ADA)).toBe(
        'delivered',
      );
      expect(host.sent).toEqual([]);
      const partial = (await events(keyOf(id))).findLast((e) => e.kind === 'owner.answer');
      expect(partial).toMatchObject({ questionBatchId: 'b-1', partial: true, by: ADA });

      expect(await service.answer(keyOf(id), 'b-1', [{ questionId: 'q2', text: 'no' }], ADA)).toBe(
        'delivered',
      );
      expect(host.answered.map((a) => a.answers.map((x) => x.questionId))).toEqual([
        ['q1'],
        ['q2'],
      ]);
      expect(host.sent).toEqual([{ key: keyOf(id), text: 'turn: Also this', priority: 'next' }]);
      // The batch is closed: a third answer finds nothing open, and nothing flushes again.
      await expect(
        service.answer(keyOf(id), 'b-1', [{ questionId: 'q2', text: 'again' }], ADA),
      ).rejects.toMatchObject({ code: 'NO_OPEN_BATCH', status: 409 });
      expect(host.sent).toHaveLength(1);
    });

    it('a skip answers every open question and flushes the held message', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await ask(log, keyOf(id), 'b-1', ['q1', 'q2']);
      await service.deliver(keyOf(id), message('Also this'));
      await service.answer(keyOf(id), 'b-1', [{ questionId: 'q1', text: 'yes' }], ADA);
      expect(await service.answer(keyOf(id), 'b-1', [], ADA, 'not now')).toBe('delivered');
      expect(host.answered.at(-1)?.answers).toEqual([
        { questionId: 'q2', text: 'Skipped: not now' },
      ]);
      expect(host.sent).toEqual([{ key: keyOf(id), text: 'turn: Also this', priority: 'next' }]);
      expect(openQuestionBatch(await events(keyOf(id)))).toBeNull();
    });

    it('refuses an answer to no open batch, or to a question the batch does not have', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await expect(
        service.answer(keyOf(id), 'b-9', [{ questionId: 'q1', text: 'x' }], ADA),
      ).rejects.toMatchObject({ code: 'NO_OPEN_BATCH' });
      await ask(log, keyOf(id), 'b-1', ['q1']);
      await expect(
        service.answer(keyOf(id), 'b-1', [{ questionId: 'qx', text: 'x' }], ADA),
      ).rejects.toMatchObject({ code: 'UNKNOWN_QUESTION', status: 422 });
      expect(await kinds(keyOf(id))).not.toContain('owner.answer');
    });

    it('parked: a partial answer waits; the complete one re-opens once with every answer and the held message', async () => {
      const id = await aConversation();
      await ask(log, keyOf(id), 'b-1', ['q1', 'q2']);
      await service.deliver(keyOf(id), message('Also this'));

      expect(await service.answer(keyOf(id), 'b-1', [{ questionId: 'q1', text: 'yes' }], ADA)).toBe(
        'waiting',
      );
      await settle();
      expect(host.opened).toEqual([]);

      expect(await service.answer(keyOf(id), 'b-1', [{ questionId: 'q2', text: 'no' }], ADA)).toBe(
        'reopening',
      );
      await settle();
      expect(host.opened).toEqual([
        [
          'My answers to your questions:',
          '- What about q1? yes',
          '- What about q2? no',
          '',
          'turn: Also this',
        ].join('\n'),
      ]);
      expect(host.sent).toEqual([]);
      expect(await kinds(keyOf(id))).toContain('status:reopening');
    });
  });

  describe('re-open in the background', () => {
    it('answers reopening before the purpose opens, and sends later messages queued, in order', async () => {
      const id = await aConversation();
      reopenGate = new Promise((resolve) => {
        releaseReopen = resolve;
      });
      expect(await service.deliver(keyOf(id), message('first'))).toBe('reopening');
      expect(await kinds(keyOf(id))).toEqual(['owner.text', 'status:received', 'status:reopening']);
      expect(host.opened).toEqual([]);
      // Two more arrive while it opens: echoed at once, waiting.
      expect(await service.deliver(keyOf(id), message('second'))).toBe('reopening');
      expect(await service.deliver(keyOf(id), message('third'))).toBe('reopening');
      expect((await kinds(keyOf(id))).filter((k) => k === 'owner.text')).toHaveLength(3);
      expect(host.sent).toEqual([]);

      releaseReopen();
      await settle();
      expect(host.opened).toEqual(['turn: first']);
      expect(host.sent).toEqual([
        { key: keyOf(id), text: 'turn: second', priority: 'next' },
        { key: keyOf(id), text: 'turn: third', priority: 'next' },
      ]);
      // Open now: the next message goes straight in.
      expect(await service.deliver(keyOf(id), message('fourth'))).toBe('sent');
    });

    it('a lease held elsewhere: error "busy elsewhere, try again", the message goes with the next open', async () => {
      const id = await aConversation();
      host.busyElsewhere = true;
      expect(await service.deliver(keyOf(id), message('first'))).toBe('reopening');
      await settle();
      expect(host.opened).toEqual([]);
      const failed = (await events(keyOf(id))).findLast((e) => e.kind === 'session.status');
      expect(failed).toMatchObject({ status: 'error', reason: 'busy elsewhere, try again' });
      expect(host.sent).toEqual([]);

      host.busyElsewhere = false;
      expect(await service.deliver(keyOf(id), message('second'))).toBe('reopening');
      await settle();
      // The undelivered message opens the session; the new one follows it, queued.
      expect(host.opened).toEqual(['turn: first']);
      expect(host.sent).toEqual([{ key: keyOf(id), text: 'turn: second', priority: 'next' }]);
    });

    it('the process at its session cap: paused with a note, the message goes with the next open', async () => {
      const id = await aConversation();
      host.capReached = true;
      expect(await service.deliver(keyOf(id), message('first'))).toBe('reopening');
      await settle();
      expect(host.opened).toEqual([]);
      const after = (await events(keyOf(id))).slice(-2);
      expect(after[0]).toMatchObject({ kind: 'session.status', status: 'paused' });
      expect(after[1]).toMatchObject({
        kind: 'system.note',
        text: 'Rogo is at its session limit; try again shortly.',
      });

      host.capReached = false;
      expect(await service.deliver(keyOf(id), message('second'))).toBe('reopening');
      await settle();
      expect(host.opened).toEqual(['turn: first']);
      expect(host.sent).toEqual([{ key: keyOf(id), text: 'turn: second', priority: 'next' }]);
    });

    it('a message to a live session sends what an earlier open could not, first', async () => {
      const id = await aConversation();
      host.busyElsewhere = true;
      await service.deliver(keyOf(id), message('first'));
      await settle();
      // Another process released it and the session is open here again.
      host.busyElsewhere = false;
      host.live.add(keyOf(id));
      expect(await service.deliver(keyOf(id), message('second'))).toBe('sent');
      expect(host.sent.map((s) => s.text)).toEqual(['turn: first', 'turn: second']);
    });
  });

  describe('plain: a key no purpose claims', () => {
    it('delivers to a live session and never re-opens a parked one', async () => {
      const key = 'run-analysis:r-1';
      expect(purposeOfKey(key)).toMatchObject({ claimed: false, id: 'r-1' });
      host.live.add(key);
      expect(await service.deliver(key, { text: 'Why?', by: ADA })).toBe('sent');
      expect(host.sent).toEqual([{ key, text: 'Why?' }]);
      host.park(key);
      expect(await service.deliver(key, { text: 'Still there?', by: ADA })).toBe('parked');
      await settle();
      expect(host.opened).toEqual([]);
      const note = (await events(key)).at(-1);
      expect(note).toMatchObject({
        kind: 'system.note',
        text: 'This conversation re-opens from its own page.',
      });
    });
  });

  describe('find and close', () => {
    it('finds a row of any purpose, with its derived key and whether it is live', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      expect(await service.find(id)).toMatchObject({
        id,
        purpose: 'test_chat',
        type: 'note',
        openedBy: ADA,
        state: 'open',
        sessionKey: keyOf(id),
        live: true,
      });
      expect(await service.find(crypto.randomUUID())).toBeNull();
    });

    it('says whether the conversation a key names is open: its room lives as long (02 S2)', async () => {
      const id = await aConversation();
      expect(await service.isConversationOpen(keyOf(id))).toBe(true);
      await store.close(id, new Date());
      expect(await service.isConversationOpen(keyOf(id))).toBe(false);
      // No conversation for the key: not open. A key no purpose claims is `plain`'s, always open.
      expect(await service.isConversationOpen(keyOf(crypto.randomUUID()))).toBe(false);
      expect(await service.isConversationOpen('run-analysis:r-1')).toBe(true);
    });

    it('closes once: state closed, the session closed, then the purpose clean-up', async () => {
      const onClosed = vi.fn(() => Promise.resolve());
      resetConversationPurposes();
      registerConversationPurpose(testPurpose({ onClosed }));
      const id = await aConversation();
      host.live.add(keyOf(id));
      await expect(service.close(id, BOB)).rejects.toMatchObject({ code: 'NOT_OPENER' });
      await service.close(id, ADA);
      expect((await store.get(id))?.state).toBe('closed');
      expect(host.closed).toEqual([keyOf(id)]);
      expect(onClosed).toHaveBeenCalledWith(expect.objectContaining({ id, state: 'closed' }));
      await service.close(id, null);
      expect(onClosed).toHaveBeenCalledTimes(1);
    });
  });

  // The workspace's release (_plans/chats-read-code.md, 1.6): on close after the session is gone and
  // before the purpose's clean-up, a failure logged and swallowed; on a park other than `shutdown`
  // for a claimed key of a purpose with `workspace`, not awaited; at boot for the recovered keys,
  // with the same filter, a key re-opening now skipped.
  describe('the workspace', () => {
    let workspaces: FakeConversationWorkspaces;
    let wsLogger: pino.Logger;
    let ws: ConversationService;

    beforeEach(() => {
      workspaces = new FakeConversationWorkspaces();
      wsLogger = pino({ level: 'silent' });
      ws = new ConversationService({
        host: () => host,
        log: () => log,
        store: () => store,
        logger: wsLogger,
        workspaces: () => workspaces,
      });
      resetConversationPurposes();
      registerConversationPurpose(testPurpose({ workspace: needs }));
      registerConversationPurpose(plainPurpose);
      // A purpose that reads no code.
      registerConversationPurpose(testPurpose({ id: 'no_code', keyPrefix: 'no-code' }));
    });

    it('a close runs host().close, then the release, then onClosed, then the conversation.closed log', async () => {
      const calls: string[] = [];
      vi.spyOn(wsLogger, 'info').mockImplementation((_obj: unknown, msg?: string) => {
        calls.push(`log:${String(msg)}`);
      });
      const close = host.close.bind(host);
      vi.spyOn(host, 'close').mockImplementation(async (key: string) => {
        calls.push(`host.close:${key}`);
        await close(key);
      });
      const release = workspaces.release.bind(workspaces);
      vi.spyOn(workspaces, 'release').mockImplementation(async (conversationId: string) => {
        calls.push(`release:${conversationId}`);
        await release(conversationId);
      });
      const onClosed = vi.fn((conv: ConversationView) => {
        calls.push(`onClosed:${conv.id}`);
        return Promise.resolve();
      });
      resetConversationPurposes();
      registerConversationPurpose(testPurpose({ workspace: needs, onClosed }));
      const id = await aConversation();
      host.live.add(keyOf(id));
      await ws.close(id, ADA);
      expect(calls).toEqual([
        `host.close:${keyOf(id)}`,
        `release:${id}`,
        `onClosed:${id}`,
        'log:conversation.closed',
      ]);
      expect(workspaces.releaseDone).toEqual([id]);
    });

    it('a release that throws is logged, and the close still reaches onClosed and its log', async () => {
      const onClosed = vi.fn(() => Promise.resolve());
      resetConversationPurposes();
      registerConversationPurpose(testPurpose({ workspace: needs, onClosed }));
      workspaces.releaseError = new Error('the folder is busy');
      const warn = vi.spyOn(wsLogger, 'warn');
      const info = vi.spyOn(wsLogger, 'info');
      const id = await aConversation();
      await ws.close(id, ADA);
      expect(workspaces.released).toEqual([id]);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ id, error: workspaces.releaseError }),
        'conversation.workspace.release_failed',
      );
      expect(onClosed).toHaveBeenCalledTimes(1);
      expect(info).toHaveBeenCalledWith({ id, purpose: 'test_chat' }, 'conversation.closed');
      expect((await store.get(id))?.state).toBe('closed');
    });

    it('a close of a purpose without workspace releases nothing', async () => {
      resetConversationPurposes();
      registerConversationPurpose(testPurpose());
      const id = await aConversation();
      await ws.close(id, ADA);
      expect(workspaces.released).toEqual([]);
    });

    it('a park releases a claimed key of a purpose with workspace, without awaiting it', () => {
      workspaces.holdReleases();
      ws.releaseOnPark(keyOf('conv-1'), 'idle');
      // Returned at once: the release started, and has not finished.
      expect(workspaces.released).toEqual(['conv-1']);
      expect(workspaces.releaseDone).toEqual([]);
      ws.releaseOnPark(keyOf('conv-2'), 'relay_failed');
      expect(workspaces.released).toEqual(['conv-1', 'conv-2']);
      workspaces.letReleasesGo();
    });

    it('a park releases nothing on shutdown, for a purpose without workspace, or an unclaimed key', async () => {
      ws.releaseOnPark(keyOf('conv-1'), 'shutdown');
      ws.releaseOnPark('no-code:conv-2', 'idle');
      ws.releaseOnPark('run-analysis:r-1', 'idle');
      await settle();
      expect(workspaces.released).toEqual([]);
    });

    it('a failed park release is logged, never thrown', async () => {
      workspaces.releaseError = new Error('gone wrong');
      const warn = vi.spyOn(wsLogger, 'warn');
      expect(() => {
        ws.releaseOnPark(keyOf('conv-1'), 'idle');
      }).not.toThrow();
      await settle();
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'conv-1' }),
        'conversation.workspace.release_failed',
      );
    });

    it('releases the recovered keys with the same filter, skipping a key re-opening now', async () => {
      const reopening = await aConversation();
      reopenGate = new Promise((resolve) => {
        releaseReopen = resolve;
      });
      expect(await ws.deliver(keyOf(reopening), message('first'))).toBe('reopening');
      workspaces.holdReleases();

      ws.releaseRecovered([
        keyOf('conv-1'),
        keyOf(reopening),
        'no-code:conv-2',
        'run-analysis:r-1',
        keyOf('conv-3'),
      ]);
      // Started, not awaited.
      expect(workspaces.released).toEqual(['conv-1', 'conv-3']);
      expect(workspaces.releaseDone).toEqual([]);
      workspaces.letReleasesGo();
      releaseReopen();
      await settle();
      expect(workspaces.releaseDone).toEqual(['conv-1', 'conv-3']);
    });
  });

  describe('the question fold', () => {
    it('keeps a batch open across a park, closes it on the last answer or a dismissed status', async () => {
      const id = await aConversation();
      await ask(log, keyOf(id), 'b-1', ['q1', 'q2']);
      await log.append(keyOf(id), {
        kind: 'session.status',
        actor: 'system',
        id: 'x-1',
        turnId: 't-1',
        ts: new Date().toISOString(),
        status: 'paused',
      });
      expect(openQuestionBatch(await events(keyOf(id)))).toMatchObject({
        refId: 'b-1',
        remaining: ['q1', 'q2'],
      });
      await ask(log, keyOf(id), 'b-2', ['q3']);
      expect(openQuestionBatches(await events(keyOf(id))).map((b) => b.refId)).toEqual([
        'b-1',
        'b-2',
      ]);
      await log.append(keyOf(id), {
        kind: 'agent.questions',
        actor: 'agent',
        id: 'd-1',
        turnId: 't-1',
        ts: new Date().toISOString(),
        refId: 'b-2',
        questions: [{ id: 'q3', question: 'q3?' }],
        status: 'dismissed',
      });
      expect(openQuestionBatch(await events(keyOf(id)))?.refId).toBe('b-1');
    });
  });

  // run-logging 9.3: a conversation a change request owns runs in the CR's frame, so the base's
  // lines carry `changeRequestId`; any other adds nothing to the frame.
  describe("the change request's frame", () => {
    const base = getLogger() as unknown as Record<symbol, unknown>;
    let original: unknown;
    let level: string;
    let lines: Record<string, unknown>[];

    beforeEach(() => {
      lines = [];
      original = base[pino.symbols.streamSym];
      level = getLogger().level;
      getLogger().level = 'debug';
      base[pino.symbols.streamSym] = {
        write: (chunk: string) => {
          lines.push(JSON.parse(chunk) as Record<string, unknown>);
        },
      };
      service = new ConversationService({
        host: () => host,
        log: () => log,
        store: () => store,
        logger: getLogger(),
      });
    });

    afterEach(() => {
      base[pino.symbols.streamSym] = original;
      getLogger().level = level;
    });

    it('a message to a CR-owned conversation logs with its changeRequestId', async () => {
      const seen: (string | undefined)[] = [];
      accept.mockImplementation(() => {
        seen.push(currentRunIds().changeRequestId);
        return Promise.resolve({ ok: true });
      });
      const id = await withRef({ changeRequestId: 'cr-77', activityRecordId: 'rec-1' });
      expect(await service.deliver(keyOf(id), message('Hello'))).toBe('sent');
      expect(seen).toEqual(['cr-77']);
      const delivered = lines.find((line) => line['msg'] === 'conversation.delivered');
      expect(delivered).toMatchObject({ key: keyOf(id), changeRequestId: 'cr-77' });

      await service.close(id, ADA);
      const closed = lines.find((line) => line['msg'] === 'conversation.closed');
      expect(closed).toMatchObject({ id, changeRequestId: 'cr-77' });
    });

    it('a conversation no change request owns adds no changeRequestId', async () => {
      const id = await withRef({ noteId: 'n1' });
      expect(await service.deliver(keyOf(id), message('Hello'))).toBe('sent');
      const delivered = lines.find((line) => line['msg'] === 'conversation.delivered');
      expect(delivered).toBeDefined();
      expect(delivered).not.toHaveProperty('changeRequestId');
    });
  });

  describe('stop a turn', () => {
    it('interrupts a running turn and writes one stop note; a second Stop does nothing', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await service.deliver(keyOf(id), message('Build it'));
      await statusOf(keyOf(id), 'thinking');
      expect(await service.interrupt({ kind: 'person', sub: ADA }, keyOf(id))).toBe('stopped');
      expect(await service.interrupt({ kind: 'person', sub: ADA }, keyOf(id))).toBe('idle');
      expect(host.interrupts).toEqual([keyOf(id)]);
      expect(await stopsOf(keyOf(id))).toHaveLength(1);
      expect((await stopsOf(keyOf(id)))[0]).toMatchObject({ text: 'Stopped', level: 'info' });
    });

    it('stops the next turn after a new message, in the order they came', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await service.deliver(keyOf(id), message('one'));
      await service.interrupt({ kind: 'person', sub: ADA }, keyOf(id));
      const [, stopped] = await Promise.all([
        service.deliver(keyOf(id), message('two')),
        service.interrupt({ kind: 'person', sub: ADA }, keyOf(id)),
      ]);
      expect(stopped).toBe('stopped');
      expect(host.interrupts).toHaveLength(2);
    });

    it('does nothing for an idle, parked or closed session', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await service.deliver(keyOf(id), message('done'));
      await statusOf(keyOf(id), 'idle');
      expect(await service.interrupt({ kind: 'person', sub: ADA }, keyOf(id))).toBe('idle');
      host.park(keyOf(id));
      expect(await service.interrupt({ kind: 'person', sub: ADA }, keyOf(id))).toBe('idle');
      expect(host.interrupts).toEqual([]);
      expect(await stopsOf(keyOf(id))).toEqual([]);
    });

    it('writes nothing when the host cannot stop the turn', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await service.deliver(keyOf(id), message('Build it'));
      host.failInterrupt = true;
      await expect(service.interrupt({ kind: 'person', sub: ADA }, keyOf(id))).rejects.toThrow(
        'did not stop',
      );
      expect(await stopsOf(keyOf(id))).toEqual([]);
    });

    it('refuses anyone who may not steer it', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await service.deliver(keyOf(id), message('Build it'));
      await expect(
        service.interrupt({ kind: 'person', sub: BOB }, keyOf(id)),
      ).rejects.toBeInstanceOf(ConversationRefusedError);
      expect(host.interrupts).toEqual([]);
    });

    it('a steer interrupts nothing and writes no stop note', async () => {
      const id = await aConversation();
      host.live.add(keyOf(id));
      await service.deliver(keyOf(id), message('one'));
      await service.deliver(keyOf(id), message('two', { priority: 'now' }));
      expect(host.interrupts).toEqual([]);
      expect(await stopsOf(keyOf(id))).toEqual([]);
    });
  });
});
