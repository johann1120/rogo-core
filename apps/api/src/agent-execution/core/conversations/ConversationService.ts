// The base conversation's one inbound path (_plans/mvp-rework/02-base-conversation.md,
// "`ConversationService` — one inbound path"). Every person's message goes through `deliver` and
// every answer through `answer`, in one order: check, then echo, then delivery. Nothing is echoed
// for a message the base or its purpose refuses, and nothing reaches the model that was not echoed
// first. The base alone holds a message typed while questions are open and flushes it when the
// batch closes; a message to a parked conversation is echoed, answered at once, and delivered by a
// re-open in the background.
//
// Each key's calls run one at a time (a per-key promise chain in this process, where hosted
// sessions live), so a retried `localId` meets the first attempt's echo and the purpose's `accept`
// runs once. Known limits, by decision: no durable outbox (a message waiting on a re-open is lost
// to a crash), dedup only within this process and the transcript tail.

import { randomUUID } from 'node:crypto';
import type { SessionEventBody } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';

import { findGrants } from '../../../organization/core/ports/Grants.port.js';
import { type RunIds, withRunContext } from '../../../run-context.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { SessionBusyError, SessionCapReachedError } from '../domain/session-errors.js';
import type { IAgentSessionLog } from '../ports/AgentSessionLog.port.js';
import type { ParkReason } from '../ports/AgentSessionService.port.js';
import { type IConversationAccess, withSessionGrants } from '../ports/ConversationAccess.port.js';
import {
  type ConversationApprovalCards,
  findConversationApprovalCards,
} from '../ports/ConversationApprovalCards.port.js';
import {
  type ConversationCallers,
  findConversationCallers,
} from '../ports/ConversationCallers.port.js';
import {
  type ConversationPurpose,
  type KeyPurpose,
  purposeById,
  purposeOfKey,
  sessionKeyOf,
} from '../ports/ConversationPurposes.port.js';
import type { ConversationRoom } from '../ports/ConversationRoom.port.js';
import type { ConversationRecord, ConversationStore } from '../ports/ConversationStore.port.js';
import {
  type AnswerOutcome,
  ConversationRefusedError,
  type Conversations,
  type ConversationView,
  type DeliverInput,
  type DeliverOutcome,
  type HeldMessage,
  TURN_STOPPED_KEY,
} from '../ports/Conversations.port.js';
import {
  type ConversationWorkspaces,
  findConversationWorkspaces,
} from '../ports/ConversationWorkspaces.port.js';
import type { EmitOptions, SessionHost } from '../ports/SessionHost.port.js';
import type { OwnerAnswerItem, SessionEvent } from '../ports/session-tools.js';
import { accessOr, accessStatus, personOfBy } from './access.js';
import { withOutcomes } from './approval-cards.js';
import {
  answersText,
  heldMessagesFor,
  openQuestionBatch,
  openQuestionBatches,
} from './question-batch.js';

// How much of the transcript the base reads to dedup a retry and fold the open batch.
export const CONVERSATION_TAIL_LIMIT = 200;

// The registry erases a purpose's type parameters: the base parses with its context schema, so
// what reaches its hooks is what that schema parsed.
type AnyPurpose = ConversationPurpose;

type WaitingOn = Extract<SessionEventBody, { kind: 'session.status' }>['waitingOn'];

export interface ConversationServiceDeps {
  host: () => SessionHost;
  log: () => IAgentSessionLog;
  store: () => ConversationStore;
  room?: () => ConversationRoom | undefined;
  logger: Logger;
  now?: () => Date;
  // Who may write (12, A2): the registered `ConversationAccess`; with none registered (a spec), one
  // over this base and the registered `Grants`, or today's parity where none is.
  access?: () => IConversationAccess;
  // Whose turn the session runs (12, A3); the registered one by default, none in a spec.
  callers?: () => ConversationCallers | undefined;
  // What the person decided on this conversation's act cards (11, A3): the next turn's text says
  // so. The registered one by default, none in a spec.
  cards?: () => ConversationApprovalCards | undefined;
  // The code a conversation reads (_plans/chats-read-code.md, 1.6): released by the base on close,
  // on a park other than `shutdown` and at boot. The registered one by default, none in a spec.
  workspaces?: () => ConversationWorkspaces | undefined;
}

// A re-open in flight for a key: the messages that arrived meanwhile, sent in order once it is open.
interface Reopen {
  waiting: Outgoing[];
}

// A turn's text on its way to the session, with the person who sent it (12, A3): the harness tells
// the sender when it consumes the text. Never put in the text the model reads.
interface Outgoing {
  text: string;
  by?: string;
}

export class ConversationService implements Conversations {
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly reopens = new Map<string, Reopen>();
  // Messages a failed re-open could not deliver, kept for the key's next open.
  private readonly undelivered = new Map<string, Outgoing[]>();
  private readonly now: () => Date;

  private readonly access: () => IConversationAccess;
  private readonly callers: () => ConversationCallers | undefined;
  private readonly cards: () => ConversationApprovalCards | undefined;
  private readonly workspaces: () => ConversationWorkspaces | undefined;

  constructor(private readonly deps: ConversationServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.access = deps.access ?? accessOr(() => this);
    this.callers = deps.callers ?? findConversationCallers;
    this.cards = deps.cards ?? findConversationApprovalCards;
    this.workspaces = deps.workspaces ?? findConversationWorkspaces;
  }

  // ── Finding a conversation ───────────────────────────────────────────────

  async find(id: string): Promise<ConversationView | null> {
    const row = await this.deps.store().get(id);
    if (row !== null) {
      // The row's purpose answers for it when it is registered (03: an intake reads closed once
      // the intake ended, whatever the row says); else the row as it is.
      const purpose = purposeById(row.purpose);
      if (purpose !== undefined && purpose.keyPrefix !== null) {
        const view = await purpose.find(row.id);
        if (view !== null) return view;
      }
      return this.viewOfRecord(row);
    }
    // No row: a ticket's conversation, which only the null-prefix purpose (cr_step) answers.
    const ticket = purposeOfKey(id);
    if (ticket?.purpose.keyPrefix !== null) return null;
    const view = await ticket.purpose.find(ticket.id);
    return view;
  }

  // A row of any purpose as the base sees it; a row purpose's own `find` may answer with this.
  viewOfRecord(row: ConversationRecord): ConversationView {
    const purpose = purposeById(row.purpose);
    const sessionKey =
      row.sessionKey ?? (purpose === undefined ? row.id : sessionKeyOf(purpose, row.id));
    return {
      id: row.id,
      purpose: row.purpose,
      type: row.type,
      ref: row.ref,
      customerId: row.customerId,
      openedBy: row.openedBy,
      state: row.state,
      sessionKey,
      live: this.deps.host().isOpen(sessionKey),
    };
  }

  async isConversationOpen(key: string): Promise<boolean> {
    try {
      const { conv } = await this.resolve(key);
      return conv.state === 'open';
    } catch (error) {
      if (error instanceof ConversationRefusedError && error.code === 'NOT_FOUND') return false;
      throw error;
    }
  }

  // The purpose and conversation a key names. A key whose prefix no purpose claims is a
  // conversation with no record of its own (`plain`): open, no subject, no owner.
  private async resolve(key: string): Promise<{ purpose: AnyPurpose; conv: ConversationView }> {
    const found: KeyPurpose | undefined = purposeOfKey(key);
    if (found === undefined) {
      throw new ConversationRefusedError('NOT_FOUND', `no conversation purpose for ${key}`, 404);
    }
    const { purpose, id, claimed } = found;
    const conv = claimed ? await purpose.find(id) : this.implicitView(purpose, key);
    if (conv === null) {
      throw new ConversationRefusedError('NOT_FOUND', `no conversation for ${key}`, 404);
    }
    return { purpose, conv };
  }

  private implicitView(purpose: AnyPurpose, key: string): ConversationView {
    return {
      id: key,
      purpose: purpose.id,
      type: null,
      ref: null,
      customerId: null,
      openedBy: null,
      state: 'open',
      sessionKey: key,
      live: this.deps.host().isOpen(key),
    };
  }

  // A person through `ConversationAccess` (NOT_FOUND → CLOSED → the purpose's write rule); a writer
  // who is not a person (a System, a step, a service) is the purpose's `others` answer.
  private async checkWrite(
    purpose: AnyPurpose,
    conv: ConversationView,
    by: string,
    closedIsFine = false,
  ): Promise<void> {
    const person = personOfBy(by);
    if (person === null) {
      if (conv.state === 'closed' && !closedIsFine) {
        throw new ConversationRefusedError('CLOSED', 'the conversation is closed', 409);
      }
      const refusal = purpose.access.others;
      if (refusal !== null) throw new ConversationRefusedError(refusal.code, refusal.message, 403);
      return;
    }
    // A close of one already closed is a no-op, but still the writer's to make: the rule is asked
    // as if it were open.
    const decision = await this.access().canWrite(
      person,
      closedIsFine ? { ...conv, state: 'open' } : conv,
    );
    if (decision.ok) return;
    throw new ConversationRefusedError(decision.code, decision.says, accessStatus(decision));
  }

  // ── deliver ──────────────────────────────────────────────────────────────

  deliver(key: string, input: DeliverInput): Promise<DeliverOutcome> {
    return this.serial(key, () => this.deliverNow(key, input));
  }

  private async deliverNow(key: string, raw: DeliverInput): Promise<DeliverOutcome> {
    const resolved = await this.resolve(key);
    return withRunContext(runIdsOf(resolved.conv), () => this.deliverResolved(key, raw, resolved));
  }

  private async deliverResolved(
    key: string,
    raw: DeliverInput,
    { purpose, conv }: { purpose: AnyPurpose; conv: ConversationView },
  ): Promise<DeliverOutcome> {
    // 1. Check: access, then the purpose's context.
    await this.checkWrite(purpose, conv, raw.by);
    const input = this.parseContext(purpose, raw);

    // 2. Dedup: a localId already echoed in the tail.
    const tail = await this.deps.log().readLatest(key, CONVERSATION_TAIL_LIMIT);
    if (
      input.localId !== undefined &&
      tail.some((event) => event.kind === 'owner.text' && event.clientId === input.localId)
    ) {
      this.deps.logger.info({ key, localId: input.localId }, 'conversation.duplicate');
      return 'duplicate';
    }

    // 3. The purpose's own checks and records. A refusal passes through, nothing echoed.
    const accepted: unknown =
      purpose.accept === undefined ? undefined : await purpose.accept(conv, input);

    // 4. Held while a question batch is open.
    const batch = openQuestionBatch(tail);

    // 5. Echo: the one point a person's message enters the transcript. A delivered message opens
    // its turn; a held one does not (it is delivered later, in the turn the answers resume).
    const priority = input.priority ?? (input.queue === true ? 'next' : undefined);
    const contextLabels =
      input.context === undefined ? [] : (purpose.contextLabels?.(input.context) ?? []);
    const replyLength =
      input.context === undefined ? undefined : purpose.replyLength?.(input.context);
    await this.echo(
      key,
      {
        kind: 'owner.text',
        actor: 'owner',
        text: input.text,
        by: input.by,
        ...(input.localId !== undefined && { clientId: input.localId }),
        ...(input.attachmentIds !== undefined && { attachmentIds: input.attachmentIds }),
        ...(priority !== undefined && { priority }),
        ...(batch !== null && { held: { reason: 'questions', batchRefId: batch.refId } }),
        ...(contextLabels.length > 0 && { contextLabels }),
        ...(replyLength !== undefined && { replyLength }),
      },
      { opensTurn: batch === null && accepted !== 'stored' },
    );

    // 6. Record only, or held for the batch.
    if (accepted === 'stored') {
      this.deps.logger.info({ key, purpose: purpose.id }, 'conversation.stored');
      await this.afterStored(key, purpose, () => purpose.afterStored?.(conv, input));
      return 'stored';
    }
    if (batch !== null) {
      this.deps.logger.info({ key, batchRefId: batch.refId }, 'conversation.held');
      return 'held';
    }

    // 7. Received, with whatever the session is still waiting on.
    await this.status(key, 'received', currentWaitingOn(tail));

    // 8. Delivery, with what the person decided on this conversation's cards since the previous
    // turn began (11, A3).
    const text = await this.withCardOutcomes(
      conv,
      previousTurnAt(tail),
      await purpose.turnText(conv, input, accepted),
    );
    return this.dispatch(
      key,
      purpose,
      conv,
      { text, by: input.by },
      priority ?? purpose.defaultPriority,
    );
  }

  // A purpose's follow-on to a stored write, after its echo: logged when it fails, never the
  // writer's refusal — the message is in the transcript and kept.
  private async afterStored(
    key: string,
    purpose: AnyPurpose,
    run: () => Promise<void> | undefined,
  ): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.deps.logger.warn(
        { key, purpose: purpose.id, err: error },
        'conversation.stored.follow_on_failed',
      );
    }
  }

  private parseContext(purpose: AnyPurpose, input: DeliverInput): DeliverInput {
    if (purpose.contextSchema === undefined) return input;
    const parsed = purpose.contextSchema.safeParse(input.context);
    if (!parsed.success) {
      throw new ConversationRefusedError('INVALID_CONTEXT', parsed.error.message, 422);
    }
    return { ...input, context: parsed.data };
  }

  // The one delivery point: earlier undelivered messages first, then this one; a parked session
  // re-opens in the background.
  private async dispatch(
    key: string,
    purpose: AnyPurpose,
    conv: ConversationView,
    out: Outgoing,
    priority: 'now' | 'next' | undefined,
  ): Promise<DeliverOutcome> {
    const reopening = this.reopens.get(key);
    if (reopening !== undefined) {
      reopening.waiting.push(out);
      return 'reopening';
    }
    const queue = [...(this.undelivered.get(key) ?? []), out];
    this.undelivered.delete(key);
    let sentCount = 0;
    for (const [at, next] of queue.entries()) {
      const last = at === queue.length - 1;
      const sent = await this.deps
        .host()
        .send(key, next.text, sendOpts(last ? priority : 'next', next.by));
      if (sent === 'parked') break;
      sentCount += 1;
    }
    queue.splice(0, sentCount);
    if (queue.length === 0) {
      this.deps.logger.info({ key, purpose: purpose.id }, 'conversation.delivered');
      return 'sent';
    }
    if (purpose.reopen === undefined) {
      this.undelivered.set(key, queue);
      await this.note(key, 'This conversation re-opens from its own page.');
      return 'parked';
    }
    await this.startReopen(key, purpose, conv, queue);
    return 'reopening';
  }

  // ── answer ───────────────────────────────────────────────────────────────

  answer(
    key: string,
    batchRefId: string,
    answers: OwnerAnswerItem[],
    by: string,
    skipReason?: string,
  ): Promise<AnswerOutcome> {
    return this.serial(key, () => this.answerNow(key, batchRefId, answers, by, skipReason));
  }

  private async answerNow(
    key: string,
    batchRefId: string,
    given: OwnerAnswerItem[],
    by: string,
    skipReason?: string,
  ): Promise<AnswerOutcome> {
    const resolved = await this.resolve(key);
    return withRunContext(runIdsOf(resolved.conv), () =>
      this.answerResolved(key, batchRefId, given, by, skipReason, resolved),
    );
  }

  private async answerResolved(
    key: string,
    batchRefId: string,
    given: OwnerAnswerItem[],
    by: string,
    skipReason: string | undefined,
    { purpose, conv }: { purpose: AnyPurpose; conv: ConversationView },
  ): Promise<AnswerOutcome> {
    // 1. Check: access, and the batch open in the tail.
    await this.checkWrite(purpose, conv, by);
    const tail = await this.deps.log().readLatest(key, CONVERSATION_TAIL_LIMIT);
    const batch = openQuestionBatches(tail).find((b) => b.refId === batchRefId);
    if (batch === undefined) {
      throw new ConversationRefusedError(
        'NO_OPEN_BATCH',
        'no open question batch has that id',
        409,
      );
    }
    const skipped = given.length === 0;
    const skipWords = skipped ? (skipReason ?? 'no reason given') : undefined;
    const answers = skipped
      ? batch.remaining.map((questionId) => ({
          questionId,
          text: `Skipped: ${skipWords ?? ''}`,
        }))
      : given;
    const unknown = answers.filter((a) => !batch.questionIds.includes(a.questionId));
    if (unknown.length > 0) {
      throw new ConversationRefusedError(
        'UNKNOWN_QUESTION',
        `the batch has no question ${unknown.map((a) => a.questionId).join(', ')}`,
        422,
      );
    }

    // 2. The purpose's own checks and records.
    const accepted =
      purpose.acceptAnswer === undefined
        ? 'deliver'
        : await purpose.acceptAnswer(conv, batch, answers, by, skipWords);

    // 3. Echo.
    const answeredNow = new Set(answers.map((a) => a.questionId));
    const remaining = batch.remaining.filter((id) => !answeredNow.has(id));
    await this.echo(key, {
      kind: 'owner.answer',
      actor: 'owner',
      questionBatchId: batchRefId,
      answers,
      partial: remaining.length > 0,
      by,
    });
    if (accepted === 'stored') {
      await this.afterStored(key, purpose, () =>
        purpose.afterStoredAnswer?.(conv, batch, answers, by, skipWords),
      );
      return 'stored';
    }

    // 4. Live: the runner accumulates a partial answer and resumes on the last.
    const closes = remaining.length === 0;
    const held = closes ? heldMessagesFor(tail, batchRefId) : [];
    const delivered = await this.deps.host().answer(key, batchRefId, answers);
    if (delivered === 'delivered') {
      // The waiting tool takes the answers at once: the turn it resumes is the answerer's.
      this.callers()?.consumed(key, by);
      this.deps.logger.info({ key, batchRefId, partial: !closes }, 'conversation.answered');
      if (held.length > 0) await this.flushHeld(key, purpose, conv, held);
      return 'delivered';
    }

    // Parked: a partial answer waits for the rest; a complete one re-opens with every answer and
    // the held messages in its first prompt.
    if (!closes) return 'waiting';
    const all = mergeAnswers(batch.answers, answers);
    const heldOut = await this.heldTexts(purpose, conv, held);
    const first: Outgoing = {
      text: await this.withCardOutcomes(
        conv,
        previousTurnAt(tail),
        [
          purpose.answerText?.(conv, batch, all, skipWords) ?? answersText(batch, all),
          ...heldOut.map((out) => out.text),
        ].join('\n\n'),
      ),
      by,
    };
    if (purpose.reopen === undefined) {
      this.undelivered.set(key, [...(this.undelivered.get(key) ?? []), first]);
      await this.note(key, 'This conversation re-opens from its own page.');
      return 'waiting';
    }
    const reopening = this.reopens.get(key);
    if (reopening !== undefined) {
      reopening.waiting.push(first);
      return 'reopening';
    }
    await this.startReopen(key, purpose, conv, [first]);
    return 'reopening';
  }

  // Held messages go once the batch closes, in order, queued behind the turn the answers resume.
  private async flushHeld(
    key: string,
    purpose: AnyPurpose,
    conv: ConversationView,
    held: readonly HeldMessage[],
  ): Promise<void> {
    for (const out of await this.heldTexts(purpose, conv, held)) {
      await this.dispatch(key, purpose, conv, out, 'next');
    }
    this.deps.logger.info({ key, count: held.length }, 'conversation.held.flushed');
  }

  private async heldTexts(
    purpose: AnyPurpose,
    conv: ConversationView,
    held: readonly HeldMessage[],
  ): Promise<Outgoing[]> {
    if (held.length === 0) return [];
    // One turn of them all is the last writer's.
    if (purpose.heldText !== undefined) {
      return [{ text: await purpose.heldText(conv, held), by: held.at(-1)?.by ?? '' }];
    }
    const texts: Outgoing[] = [];
    for (const row of held) texts.push({ text: await purpose.turnText(conv, row), by: row.by });
    return texts;
  }

  // ── Re-open, in the background ───────────────────────────────────────────

  // `reopening` is written and the caller answered before the purpose opens the session; messages
  // that arrive meanwhile wait on the key's entry and go, queued and in order, once it is open. A
  // failed open keeps every message for the key's next open and never counts as delivery.
  private async startReopen(
    key: string,
    purpose: AnyPurpose,
    conv: ConversationView,
    messages: Outgoing[],
  ): Promise<void> {
    const [first, ...rest] = messages;
    if (first === undefined) return;
    const entry: Reopen = { waiting: [...rest] };
    this.reopens.set(key, entry);
    await this.status(key, 'reopening');
    this.deps.logger.info({ key, purpose: purpose.id }, 'conversation.reopen.started');
    if (purpose.reopen === undefined) return;
    void (async () => {
      try {
        // The first message is the opening prompt: the session takes it up as it opens.
        await this.reopenForWriter(key, purpose, conv, first);
      } catch (error) {
        this.reopens.delete(key);
        this.undelivered.set(key, [first, ...entry.waiting, ...(this.undelivered.get(key) ?? [])]);
        await this.reopenFailed(key, error);
        return;
      }
      // Off the reopen entry only once the waiting ones are sent, so a message that arrives while
      // they go joins the end of the line.
      for (let next = entry.waiting[0]; next !== undefined; next = entry.waiting[0]) {
        try {
          const sent = await this.deps.host().send(key, next.text, sendOpts('next', next.by));
          if (sent === 'parked') break;
        } catch (error) {
          this.deps.logger.warn({ key, error }, 'conversation.reopen.flush_failed');
          break;
        }
        entry.waiting.shift();
      }
      this.reopens.delete(key);
      if (entry.waiting.length > 0) {
        this.undelivered.set(key, [...entry.waiting, ...(this.undelivered.get(key) ?? [])]);
      }
    })();
  }

  private async reopenForWriter(
    key: string,
    purpose: AnyPurpose,
    conv: ConversationView,
    first: Outgoing,
  ) {
    const { by, text } = first;
    const open = async () => {
      if (by !== undefined) this.callers()?.consumed(key, by);
      await purpose.reopen?.(conv, text, by);
    };
    if (by === undefined || !findGrants()) return open();
    const writer = personOfBy(by);
    if (!writer) return open();
    await withSessionGrants(writer.sub, true, async () => {
      await this.checkWrite(purpose, conv, by);
      await open();
    });
  }

  private async reopenFailed(key: string, error: unknown): Promise<void> {
    const message = errorMessage(error);
    this.deps.logger.warn({ key, error }, 'conversation.reopen.failed');
    try {
      if (error instanceof SessionBusyError) {
        // 01's lease is held by another process: not delivered; the next open sends it.
        await this.status(key, 'error', undefined, 'busy elsewhere, try again');
      } else if (error instanceof SessionCapReachedError) {
        await this.status(key, 'paused', undefined, 'at the session limit');
        await this.note(key, 'Rogo is at its session limit; try again shortly.');
      } else {
        await this.status(key, 'error', undefined, message);
      }
    } catch (emitError) {
      this.deps.logger.warn({ key, error: emitError }, 'conversation.reopen.status_failed');
    }
  }

  // ── close ────────────────────────────────────────────────────────────────

  interrupt(person: PersonActor, key: string): Promise<'stopped' | 'idle'> {
    return this.serial(key, () => this.interruptNow(person, key));
  }

  private async interruptNow(person: PersonActor, key: string): Promise<'stopped' | 'idle'> {
    const decision = await this.access().canSteer(person, key);
    if (!decision.ok)
      throw new ConversationRefusedError(decision.code, decision.says, accessStatus(decision));
    if (!this.deps.host().isOpen(key)) return 'idle';
    const tail = await this.deps.log().readLatest(key, CONVERSATION_TAIL_LIMIT);
    if (!turnRunning(tail)) return 'idle';
    await this.deps.host().interrupt(key);
    await this.deps.host().emit(key, {
      kind: 'system.note',
      actor: 'system',
      level: 'info',
      text: 'Stopped',
      key: `${TURN_STOPPED_KEY}${randomUUID()}`,
    });
    this.deps.logger.info({ key }, 'conversation.stopped');
    return 'stopped';
  }

  async close(id: string, by: string | null): Promise<void> {
    const row = await this.deps.store().get(id);
    if (row === null) {
      throw new ConversationRefusedError('NOT_FOUND', `no conversation ${id}`, 404);
    }
    const purpose = purposeById(row.purpose);
    const conv = this.viewOfRecord(row);
    await withRunContext(runIdsOf(conv), () => this.closeResolved(id, by, row, purpose, conv));
  }

  private async closeResolved(
    id: string,
    by: string | null,
    row: ConversationRecord,
    purpose: AnyPurpose | undefined,
    conv: ConversationView,
  ): Promise<void> {
    if (by !== null && purpose !== undefined) await this.checkWrite(purpose, conv, by, true);
    await this.serial(conv.sessionKey, async () => {
      if (!(await this.deps.store().close(id, this.now()))) return;
      this.reopens.delete(conv.sessionKey);
      this.undelivered.delete(conv.sessionKey);
      await this.deps.host().close(conv.sessionKey);
      this.deps.room?.()?.endRoom(conv.sessionKey);
      // The workspace goes once the session is gone (a release before `host().close` would delete
      // files under a running session); a failure is logged and the close carries on.
      if (purpose?.workspace !== undefined) await this.releaseWorkspace(id, 'close');
      await purpose?.onClosed?.({ ...conv, state: 'closed', live: false });
      this.deps.logger.info({ id, purpose: row.purpose }, 'conversation.closed');
    });
  }

  // ── The workspace's release (_plans/chats-read-code.md, 1.6) ─────────────

  // A park's listener (`hostedSessions.onParked(listener)`): a session parked for any reason but
  // `shutdown` releases its conversation's workspace — when the key's purpose claims it and defines
  // `workspace`. Not awaited: park listeners are awaited before teardown, and the release enters
  // the engine's per-id chain at once, so a re-open's prepare is ordered after it. A shutdown keeps
  // the checkout: the next boot releases it (`releaseRecovered`).
  releaseOnPark(key: string, reason: ParkReason): void {
    if (reason === 'shutdown') return;
    const id = this.workspaceIdOf(key);
    if (id === null) return;
    void this.releaseWorkspace(id, 'park');
  }

  // At boot, the keys of the sessions the api stopped under (`hostedSessions.recover()`): parked
  // with `shutdown`, so nothing released them. The same filter as a park; a key re-opening in this
  // process now is skipped. Not awaited per key.
  releaseRecovered(keys: readonly string[]): void {
    for (const key of keys) {
      if (this.reopens.has(key)) continue;
      const id = this.workspaceIdOf(key);
      if (id === null) continue;
      void this.releaseWorkspace(id, 'recovered');
    }
  }

  // The conversation id a key names when its purpose claims it and defines `workspace`.
  private workspaceIdOf(key: string): string | null {
    const found = purposeOfKey(key);
    if (found?.claimed !== true || found.purpose.workspace === undefined) return null;
    return found.id;
  }

  // Never throws: a failed release is logged, and whatever called it carries on.
  private async releaseWorkspace(id: string, on: 'close' | 'park' | 'recovered'): Promise<void> {
    const workspaces = this.workspaces();
    if (workspaces === undefined) return;
    try {
      await workspaces.release(id);
    } catch (error) {
      this.deps.logger.warn({ id, on, error }, 'conversation.workspace.release_failed');
    }
  }

  // ── Purpose events (A5) ──────────────────────────────────────────────────

  async emitPurposeEvent(
    key: string,
    name: string,
    payload: unknown,
    refId?: string,
  ): Promise<void> {
    const { purpose, conv } = await this.resolve(key);
    await withRunContext(runIdsOf(conv), () =>
      this.emitResolved(key, purpose, name, payload, refId),
    );
  }

  private async emitResolved(
    key: string,
    purpose: AnyPurpose,
    name: string,
    payload: unknown,
    refId: string | undefined,
  ): Promise<void> {
    // Own properties only: a name like `constructor` is no event of the purpose's.
    const schema = new Map(Object.entries(purpose.events ?? {})).get(name);
    if (schema === undefined) {
      this.deps.logger.warn(
        { key, purpose: purpose.id, name },
        'conversation.purpose_event.unknown',
      );
      throw new ConversationRefusedError(
        'UNKNOWN_EVENT',
        `the ${purpose.id} conversation has no event ${name}`,
        422,
      );
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      this.deps.logger.warn(
        { key, purpose: purpose.id, name, issues: parsed.error.issues.length },
        'conversation.purpose_event.invalid',
      );
      throw new ConversationRefusedError(
        'INVALID_EVENT',
        `${purpose.id}.${name}: ${parsed.error.message}`,
        422,
      );
    }
    await this.deps.host().emit(key, {
      kind: 'purpose.event',
      actor: 'agent',
      purpose: purpose.id,
      name,
      payload: parsed.data,
      ...(refId !== undefined && { refId }),
    });
  }

  // ── internals ────────────────────────────────────────────────────────────

  // The turn's text, after a line per card of this conversation decided since `since` and not yet
  // told the model (11, A3). The store is the source, so a lost event still reaches the model; a
  // read that fails sends the text as it was.
  private async withCardOutcomes(
    conv: ConversationView,
    since: Date | null,
    text: string,
  ): Promise<string> {
    const cards = this.cards();
    if (cards === undefined) return text;
    try {
      return withOutcomes(await cards.outcomeLines(conv.id, since), text);
    } catch (error) {
      this.deps.logger.warn({ id: conv.id, error }, 'conversation.card_outcomes.unread');
      return text;
    }
  }

  // One call at a time per key, in arrival order; a failed call does not stop the next.
  private serial<T>(key: string, run: () => Promise<T>): Promise<T> {
    const before = this.chains.get(key) ?? Promise.resolve();
    const next = before.then(run, run);
    const settled = next.then(
      () => null,
      // silent-catch-ok: the tail only orders the next run; the caller sees the failure through `next`
      () => null,
    );
    this.chains.set(key, settled);
    void settled.then(() => {
      if (this.chains.get(key) === settled) this.chains.delete(key);
    });
    return next;
  }

  // The echo fails closed: an echo that did not land sends nothing.
  private async echo(key: string, body: SessionEventBody, opts?: EmitOptions): Promise<void> {
    try {
      await this.deps.host().emit(key, body, opts);
    } catch (error) {
      this.deps.logger.warn({ key, kind: body.kind, error }, 'conversation.echo.failed');
      throw new ConversationRefusedError('ECHO_FAILED', 'the message could not be recorded', 503);
    }
  }

  private async status(
    key: string,
    status: 'received' | 'reopening' | 'paused' | 'error',
    waitingOn?: WaitingOn,
    reason?: string,
  ): Promise<void> {
    await this.deps.host().emit(key, {
      kind: 'session.status',
      actor: 'system',
      status,
      ...(waitingOn !== undefined && { waitingOn }),
      ...(reason !== undefined && { reason }),
    });
  }

  private async note(key: string, text: string): Promise<void> {
    await this.deps.host().emit(key, { kind: 'system.note', actor: 'system', level: 'info', text });
  }
}

// The run a conversation belongs to, for its lines' frame (run-logging 9.3): a change request's
// conversation — a step-in on a run's thread, a run copy, the CR assist — names its CR in its ref,
// so what the base logs for it carries `changeRequestId`. Any other conversation adds nothing.
function runIdsOf(conv: ConversationView): RunIds {
  const ref: unknown = conv.ref;
  if (ref === null || typeof ref !== 'object') return {};
  const { changeRequestId } = ref as Record<string, unknown>;
  return typeof changeRequestId === 'string' && changeRequestId !== '' ? { changeRequestId } : {};
}

// When the previous turn began: the latest delivered (not held) message of a person in the tail;
// null when there is none (every decided card of the conversation is then said).
function previousTurnAt(tail: readonly SessionEvent[]): Date | null {
  const latest = tail.findLast((event) => event.kind === 'owner.text' && event.held === undefined);
  return latest === undefined ? null : new Date(latest.ts);
}

const RUNNING: ReadonlySet<string> = new Set([
  'started',
  'received',
  'thinking',
  'streaming',
  'waiting_owner',
  'resumed',
]);

function turnRunning(tail: readonly SessionEvent[]): boolean {
  const turnAt = tail.findLastIndex(
    (event) => event.kind === 'owner.text' && event.held === undefined,
  );
  const since = tail.slice(Math.max(turnAt, 0));
  if (
    since.some(
      (event) => event.kind === 'system.note' && event.key?.startsWith(TURN_STOPPED_KEY) === true,
    )
  )
    return false;
  const latest = since.findLast((event) => event.kind === 'session.status');
  return latest?.kind === 'session.status' && RUNNING.has(latest.status);
}

// What the session is still waiting on, from its latest status.
function currentWaitingOn(tail: readonly SessionEvent[]): WaitingOn {
  const latest = tail.findLast((event) => event.kind === 'session.status');
  return latest?.kind === 'session.status' ? latest.waitingOn : undefined;
}

function mergeAnswers(
  earlier: readonly OwnerAnswerItem[],
  now: readonly OwnerAnswerItem[],
): OwnerAnswerItem[] {
  const ids = new Set(now.map((a) => a.questionId));
  return [...earlier.filter((a) => !ids.has(a.questionId)), ...now];
}

// The priority as sent (left out, the runner's own default), and the sender (12, A3).
function sendOpts(
  priority: 'now' | 'next' | undefined,
  by: string | undefined,
): { priority?: 'now' | 'next'; by?: string } {
  return {
    ...(priority !== undefined && { priority }),
    ...(by !== undefined && by !== '' && { by }),
  };
}
