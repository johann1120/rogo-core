// A run's ask of the person, from its ticket to its answer (_plans/mvp-rework/05-asking-the-person.md,
// "The route, end to end" and "API"). Core: ports only.
//
//   open      the asking run ended on its ask: an `ask` ticket on the step's slot (a pending ask
//             ticket on the slot whose ask is answered is resolved first — a "Update accepted,
//             resolve failed" leaves one), the ask `asked` with the session the answer resumes,
//             `cr.human.requested` (kind `ask`). The workflow waits on the slot.
//   answer    the one acceptance operation, for the route and the sweep alike:
//               claim the ask (the `ask` chat hold closes, a chat reopen is refused)
//               → end the chat's hold on the session (mid-turn → 409, the claim released, nothing
//                 stored: a corrected retry is accepted)
//               → store the answers (once)
//               → deliver the typed ask-answer Update bound to this park (a failure keeps the ticket pending: the
//                 answers are saved, and the sweep delivers them)
//               → resolve the ticket `answered` (compare-and-set)
//   redeliver the sweep's half: an answered ask whose ticket is still pending is delivered and
//             resolved again
//   view      the ask as the page shows it, with whether "Talk about it" can open
//
// `decideTicket` refuses an `ask` ticket, and rogo-cr's `answer_ticket` does: a person answers the
// agent's question — on the CR page, or through rogo-cr's `answer_ask` on their card (`answer`).

import type { PersonAskAnswerItem, PersonAskChatRefusal, PersonAskView } from '@rogo/api-schemas';
import type { Logger } from 'pino';

import type { AgentContext } from '../../../../agent-execution/core/domain/agent.js';
import type { TicketSlot } from '../../../../agent-execution/core/domain/interactive-ticket.js';
import type { IInteractiveTicketService } from '../../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { withRunContext } from '../../../../run-context.js';
import type { IEventPublisher } from '../../../../shared/core/ports/EventPublisher.port.js';
import type { CrHumanRequestedData, WorkflowEvent } from '../../domain/workflow.js';
import type { ICrChangeNotifier } from '../../ports/CrChangeNotifier.port.js';
import {
  type CrStateProjection,
  getCrStateReader,
  type ICrStateReader,
} from '../../ports/CrStateReader.port.js';
import type { IPersonAskStore, PersonAskRow } from '../../ports/PersonAsks.port.js';
import { requireCrInput } from '../../state/control-inputs.js';
import { answerProblems } from './render-answers.js';

// A refusal the routes map once: its code, its HTTP status, its message.
export class PersonAskRefusedError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409,
  ) {
    super(message);
    this.name = 'PersonAskRefusedError';
  }
}

// The step-in chat on the asking session (04's `StepInChat`): its hold on the session ended before
// an answer is accepted, and whether "Talk about it" can open it.
export interface PersonAskChat {
  // Idempotent with no session live; throws a refusal coded `CHAT_MID_TURN` while a turn is in
  // flight.
  closeDriverOf(sessionKey: string): Promise<void>;
  chatOf(
    sessionKey: string,
  ): Promise<
    { available: true; conversationId: string } | { available: false; reason: PersonAskChatRefusal }
  >;
}

export interface PersonAskServiceDeps {
  readonly store: () => IPersonAskStore;
  readonly tickets: () => IInteractiveTicketService;
  readonly states?: () => Pick<ICrStateReader, 'read'>;
  readonly input?: typeof requireCrInput;
  readonly events: () => IEventPublisher;
  readonly notifier: () => ICrChangeNotifier;
  readonly chat?: () => PersonAskChat | undefined;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  readonly now?: () => Date;
}

export interface OpenAskInput {
  readonly context: AgentContext;
  readonly askId: string;
  // The provider session the asking run ended on: what the answer resumes.
  readonly sessionId: string | null;
}

export interface AnswerAskInput {
  readonly changeRequestId: string;
  readonly askId: string;
  readonly answers: readonly PersonAskAnswerItem[];
  // The person's `sub`.
  readonly by: string;
}

export interface AnswerAskResult {
  // The workflow was told; false when the Update is unconfirmed and the sweep will deliver it.
  readonly delivered: boolean;
}

export class PersonAskService {
  constructor(private readonly deps: PersonAskServiceDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  async open(input: OpenAskInput): Promise<{ ticketId: string; slot: TicketSlot }> {
    const { context, askId } = input;
    const ask = await this.deps.store().get(askId);
    if (ask === null) throw new Error(`person ask ${askId} not found`);
    const slot: TicketSlot = {
      changeRequestId: context.changeRequestId,
      phaseId: context.phase?.phaseId ?? null,
      activityType: context.activityType,
      stepKey: context.stepKey,
    };
    await this.resolveAnsweredOnSlot(slot);
    const ticket = await this.deps.tickets().create({
      slot,
      activityRecordId: context.activityRecordId,
      kind: 'ask',
      context,
      promptSeed: null,
      priorComments: [],
    });
    await this.deps.store().markAsked(askId, { ticketId: ticket.id, sessionId: input.sessionId });
    await this.publishRequested(context, ticket.id);
    withRunContext({ changeRequestId: context.changeRequestId, ticketId: ticket.id }, () => {
      this.deps.logger.info({ askId, stepKey: slot.stepKey }, 'person_ask.opened');
    });
    return { ticketId: ticket.id, slot };
  }

  async answer(input: AnswerAskInput): Promise<AnswerAskResult> {
    const ask = await this.askOf(input.changeRequestId, input.askId);
    const ticketId = await this.pendingTicketOf(ask);
    const problems = answerProblems(ask.items, input.answers);
    if (problems.length > 0) {
      throw new PersonAskRefusedError(
        'INVALID_ANSWERS',
        `Answer every item: ${problems.join('; ')}`,
        422,
      );
    }
    // Stored already (an unconfirmed Update): deliver what was stored.
    if (ask.answers !== null) return await this.deliver(ask, ticketId, ask.answeredBy ?? input.by);
    const projection = await this.waitingProjection(ask);
    const claimed = await this.deps.store().claim(ask.id, this.now());
    if (claimed === null) {
      throw new PersonAskRefusedError('BEING_ANSWERED', 'Someone is answering it already');
    }
    try {
      if (ask.sessionKey !== null) await this.deps.chat?.()?.closeDriverOf(ask.sessionKey);
    } catch (error) {
      await this.deps.store().release(ask.id);
      if (codeOf(error) === 'CHAT_MID_TURN') {
        throw new PersonAskRefusedError(
          'CHAT_MID_TURN',
          'The agent is still replying in the chat: send your answers once it has',
        );
      }
      throw error;
    }
    const stored = await this.deps
      .store()
      .storeAnswers(ask.id, input.answers, input.by, this.now());
    await this.deps
      .notifier()
      .bump(ask.changeRequestId, 'ticket.resolved', ask.phaseId ?? undefined);
    return await this.deliver(stored ?? ask, ticketId, input.by, projection);
  }

  // The sweep (`reconcile-ticket.ts`): an answered ask whose ticket is still pending is delivered
  // again; any other is left alone.
  async redeliver(ticketId: string): Promise<'answered' | 'unchanged'> {
    const ask = await this.deps.store().findByTicket(ticketId);
    if (ask?.answers == null) return 'unchanged';
    try {
      if (ask.sessionKey !== null) await this.deps.chat?.()?.closeDriverOf(ask.sessionKey);
    } catch (error) {
      // Left for the next sweep, as always; the cause is on the line (run-logging 9.2).
      withRunContext({ changeRequestId: ask.changeRequestId, ticketId }, () => {
        this.deps.logger.warn({ askId: ask.id, err: error }, 'person_ask.redeliver.chat_busy');
      });
      return 'unchanged';
    }
    const { delivered } = await this.deliver(ask, ticketId, ask.answeredBy ?? 'system:reconciler');
    return delivered ? 'answered' : 'unchanged';
  }

  // Every ask of the change request, as the page shows it, oldest first.
  async list(changeRequestId: string): Promise<PersonAskView[]> {
    const asks = await this.deps.store().listForChangeRequest(changeRequestId);
    const shown = asks.filter((ask) => ask.state === 'asked');
    return await Promise.all(shown.map((ask) => this.viewOf(ask)));
  }

  async view(changeRequestId: string, askId: string): Promise<PersonAskView> {
    return await this.viewOf(await this.askOf(changeRequestId, askId));
  }

  private async viewOf(ask: PersonAskRow): Promise<PersonAskView> {
    const ticket = ask.ticketId === null ? null : await this.deps.tickets().findById(ask.ticketId);
    return {
      id: ask.id,
      changeRequestId: ask.changeRequestId,
      activityType: ask.activityType,
      stepKey: ask.stepKey,
      activityRecordId: ask.activityRecordId,
      state: ask.state,
      ticketId: ask.ticketId,
      ticketStatus: ticket?.status ?? null,
      items: [...ask.items],
      judge: ask.judge,
      answers: ask.answers === null ? null : [...ask.answers],
      answeredBy: ask.answeredBy,
      answeredAt: ask.answeredAt?.toISOString() ?? null,
      createdAt: ask.createdAt.toISOString(),
      chat: await this.chatOf(ask, ticket?.status ?? null),
    };
  }

  // The `ask` chat hold: open while an ask on the session is asked and neither claimed nor
  // answered — not keyed on the ticket, whose status changes only after the Update is accepted.
  async holdOpen(changeRequestId: string, sessionKey: string): Promise<boolean> {
    const asks = await this.deps.store().listForChangeRequest(changeRequestId);
    return asks.some(
      (ask) =>
        ask.sessionKey === sessionKey &&
        ask.state === 'asked' &&
        ask.ticketId !== null &&
        ask.claimedAt === null &&
        ask.answers === null,
    );
  }

  private async askOf(changeRequestId: string, askId: string): Promise<PersonAskRow> {
    const ask = await this.deps.store().get(askId);
    if (ask?.changeRequestId !== changeRequestId) {
      throw new PersonAskRefusedError('NOT_FOUND', `No ask ${askId} on this change request`, 404);
    }
    return ask;
  }

  private async pendingTicketOf(ask: PersonAskRow): Promise<string> {
    if (ask.state !== 'asked' || ask.ticketId === null) {
      throw new PersonAskRefusedError('NOT_ASKED', 'The ask is not waiting for an answer');
    }
    const ticket = await this.deps.tickets().findById(ask.ticketId);
    if (ticket?.status !== 'pending') {
      throw new PersonAskRefusedError(
        'TICKET_NOT_PENDING',
        'The step no longer waits for this answer (it was answered, redone or cancelled)',
      );
    }
    return ticket.id;
  }

  private async waitingProjection(ask: PersonAskRow): Promise<CrStateProjection> {
    const projection = await (this.deps.states ?? getCrStateReader)().read(ask.changeRequestId);
    const park = projection?.state.park;
    const sources = [park?.sourceRef, ...(park?.sourceRefs ?? [])];
    if (
      projection === null ||
      park?.kind !== 'ask_wait' ||
      !sources.some((source) => source?.kind === 'ask' && source.id === ask.id)
    ) {
      throw new PersonAskRefusedError(
        'NOT_PARKED_YET',
        'The change request is not waiting for this ask yet',
      );
    }
    return projection;
  }

  // Confirm the typed input before resolving (compare-and-set): an unconfirmed Update keeps the ticket pending and the
  // answers stored; the sweep delivers them.
  private async deliver(
    ask: PersonAskRow,
    ticketId: string,
    by: string,
    projection?: CrStateProjection,
  ): Promise<AnswerAskResult> {
    try {
      const receipt = await (this.deps.input ?? requireCrInput)({
        changeRequestId: ask.changeRequestId,
        action: { kind: 'ask_answer', askId: ask.id },
        source: { kind: 'ask', id: ask.id },
        data: { askId: ask.id, by: ask.answeredBy ?? by },
        ...(projection === undefined ? {} : { projection }),
      });
      if (!receipt.accepted) throw new Error(receipt.reason ?? 'answer input refused');
    } catch (error) {
      withRunContext({ changeRequestId: ask.changeRequestId, ticketId }, () => {
        this.deps.logger.warn({ askId: ask.id, err: error }, 'person_ask.input_unconfirmed');
      });
      return { delivered: false };
    }
    await this.deps.tickets().resolve(ticketId, {
      outcome: 'answered',
      comments: `Answered ${String(ask.items.length)} item${ask.items.length === 1 ? '' : 's'}.`,
      resolvedByUserId: by.startsWith('system:') ? null : by,
    });
    withRunContext({ changeRequestId: ask.changeRequestId, ticketId }, () => {
      this.deps.logger.info({ askId: ask.id, by }, 'person_ask.answered');
    });
    return { delivered: true };
  }

  // A pending ask ticket on the slot whose ask is answered (the Update was accepted, the resolve did
  // not): resolved before the next ask's ticket is opened.
  private async resolveAnsweredOnSlot(slot: TicketSlot): Promise<void> {
    const pending = await this.deps.tickets().findPendingForSlot(slot);
    if (pending?.kind !== 'ask') return;
    const ask = await this.deps.store().findByTicket(pending.id);
    if (ask?.answers == null) return;
    await this.deps.tickets().resolve(pending.id, {
      outcome: 'answered',
      comments: `Answered ${String(ask.items.length)} item${ask.items.length === 1 ? '' : 's'}.`,
      resolvedByUserId: ask.answeredBy?.startsWith('system:') === true ? null : ask.answeredBy,
    });
  }

  private async publishRequested(context: AgentContext, ticketId: string): Promise<void> {
    const phaseId = context.phase?.phaseId ?? null;
    const data: CrHumanRequestedData = {
      ticketId,
      activityType: context.activityType,
      phaseId,
      kind: 'ask',
      activityRecordId: context.activityRecordId,
    };
    const event: WorkflowEvent = {
      type: 'cr.human.requested',
      correlationId: context.correlationId,
      changeRequestId: context.changeRequestId,
      occurredAt: this.now().toISOString(),
      data: data as unknown as Record<string, unknown>,
      ...(phaseId !== null && { phaseId }),
    };
    await this.deps.events().publish(event);
  }

  private async chatOf(
    ask: PersonAskRow,
    ticketStatus: string | null,
  ): Promise<PersonAskView['chat']> {
    const chat = this.deps.chat?.();
    if (ask.sessionKey === null || chat === undefined) {
      return { available: false, reason: 'not_headless' };
    }
    if (ticketStatus !== 'pending' || ask.claimedAt !== null || ask.answers !== null) {
      return { available: false, reason: 'no_session' };
    }
    return await chat.chatOf(ask.sessionKey);
  }
}

function codeOf(error: unknown): string | null {
  if (error === null || typeof error !== 'object') return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

let _service: PersonAskService | undefined;
let _chat: PersonAskChat | undefined;

// The step-in chat, in the api alone (04's `StepInChat`): the worker opens asks, it never answers.
export function registerPersonAskChat(chat: PersonAskChat): void {
  _chat = chat;
}

export function findPersonAskChat(): PersonAskChat | undefined {
  return _chat;
}

export function registerPersonAskService(service: PersonAskService): void {
  _service = service;
}

// Undefined where none is wired.
export function findPersonAskService(): PersonAskService | undefined {
  return _service;
}

export function getPersonAskService(): PersonAskService {
  if (_service === undefined) {
    throw new Error('PersonAskService not wired. Call wireInfrastructurePorts() first.');
  }
  return _service;
}

export function resetPersonAskService(): void {
  _service = undefined;
  _chat = undefined;
}
