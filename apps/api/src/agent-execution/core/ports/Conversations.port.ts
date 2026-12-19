// The base conversation's service surface (_plans/mvp-rework/02-base-conversation.md, "The base's
// interface"). Every person's message or answer — REST, socket, (03) intake's acts and the retro's
// follow-ups — goes through `deliver` or `answer`, and nothing else echoes: check, then echo, then
// delivery. Implemented by `ConversationService` (`core/conversations/`), registered from the
// composition root; a purpose reaches it through this port and never imports the service.

import type { PersonActor } from '../../../shared/core/domain/actor.js';
import type { AskAccess } from '../../../shared/core/domain/ask-access.js';
import type { OwnerAnswerItem } from './session-tools.js';

// One conversation as the base sees it, whatever its purpose. `sessionKey` is derived when the row
// has none yet, so a conversation with no session still has its key.
export interface ConversationView {
  // Hosted Ask only: resolved once at its open boundary, carried into tool/workspace mounting.
  askAccess?: AskAccess;
  id: string;
  purpose: string;
  // The subject: null type for a conversation with no row (a ticket's `cr_step`, `plain`).
  type: string | null;
  ref: unknown;
  customerId: string | null;
  openedBy: string | null;
  state: 'open' | 'closed';
  sessionKey: string;
  // The host has a session for the key now.
  live: boolean;
}

export interface DeliverInput<Context = unknown> {
  text: string;
  // The REST body's optimistic-echo key, stored as the event's `clientId`.
  localId?: string;
  attachmentIds?: string[];
  priority?: 'now' | 'next';
  // true = priority 'next' (today's `queue: true` callers).
  queue?: boolean;
  context?: Context;
  // A person's sub, or (03) a System's actor id; never model text.
  by: string;
}

// One `agent.questions` batch as the transcript folds it: its questions, the answers given so far
// (by `owner.answer` rows) and the question ids still open.
export interface QuestionBatch {
  refId: string;
  questions: Record<string, unknown>[];
  questionIds: string[];
  answers: OwnerAnswerItem[];
  remaining: string[];
}

// A message held while a batch was open, as it is flushed when the batch closes.
export interface HeldMessage {
  text: string;
  attachmentIds?: string[];
  contextLabels?: string[];
  replyLength?: 'short' | 'detailed';
  by: string;
  localId?: string;
}

export type DeliverOutcome =
  | 'sent'
  | 'held'
  | 'stored'
  | 'reopening'
  | 'duplicate'
  // A purpose with no `reopen` (`plain`) and no session: echoed and kept, not delivered.
  | 'parked';

export type AnswerOutcome = 'delivered' | 'stored' | 'waiting' | 'reopening';

export const TURN_STOPPED_KEY = 'turn.stopped:';

export interface Conversations {
  // A row of any purpose, else the null-prefix purpose's (a ticket's) view; null when neither has it.
  find(id: string): Promise<ConversationView | null>;
  // Whether the conversation a session key names is open (02 S2): its room lives exactly as long.
  // A key no conversation answers for is not open.
  isConversationOpen(key: string): Promise<boolean>;
  deliver(key: string, input: DeliverInput): Promise<DeliverOutcome>;
  // Empty `answers` is a skip: every open question is answered `Skipped: <skipReason>`, which
  // closes the batch.
  answer(
    key: string,
    batchRefId: string,
    answers: OwnerAnswerItem[],
    by: string,
    skipReason?: string,
  ): Promise<AnswerOutcome>;
  // A row purpose's end: state closed, the session closed, the room ended, then `onClosed`.
  close(id: string, by: string | null): Promise<void>;
  interrupt(person: PersonActor, key: string): Promise<'stopped' | 'idle'>;
  // A purpose's own event into the conversation's transcript (A5): its payload checked against the
  // purpose's registered schema for `name` BEFORE the append — an unknown name is refused 422
  // `UNKNOWN_EVENT`, a payload that fails 422 `INVALID_EVENT`, and nothing is written.
  emitPurposeEvent(key: string, name: string, payload: unknown, refId?: string): Promise<void>;
}

// A refusal the routes map once: its code, its HTTP status and its message. A purpose's own
// refusals (`NOT_OPENER`, `CLOSED`, `NO_AGENT`, …) pass through with their codes.
export class ConversationRefusedError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409,
    // What a screen can act on, as a purpose's own refusal carries it (03: intake's `missing`).
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ConversationRefusedError';
  }
}

let _impl: Conversations | undefined;

export function registerConversations(impl: Conversations): void {
  _impl = impl;
}

export function getConversations(): Conversations {
  if (!_impl) {
    throw new Error('Conversations not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

// The registered base, or none (a harness that wires no conversations): the realtime relay asks
// per message rather than at construction.
export function findConversations(): Conversations | undefined {
  return _impl;
}

export function resetConversations(): void {
  _impl = undefined;
}
