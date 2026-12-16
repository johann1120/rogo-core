import type { SessionEvent } from '@rogo/api-schemas';
import {
  SITE_CONVERSATION_EVENTS_PAGE,
  type SiteAnswer,
  type SiteConversation,
  type SiteConversationEvents,
  type SiteConversationState,
  type SiteConversationSubject,
} from '@rogo/site-api';
import {
  ASK_SITE_MESSAGES_PER_CUSTOMER_PER_DAY,
  ASK_SITE_MESSAGES_PER_PERSON_PER_DAY,
  ASK_SITE_OPEN_PER_PERSON,
} from '../../../platform/core/domain/settings/ask.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import { person } from '../../../shared/core/domain/actor.js';
import { askSiteOf } from '../../../shared/core/domain/ask-access.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import {
  type AttachmentFile,
  type Attachments,
  getAttachments,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { undoConversationAct } from '../conversations/acts.js';
import { decideConversationCard } from '../conversations/card-decision.js';
import { getAgentSessionLog, type IAgentSessionLog } from '../ports/AgentSessionLog.port.js';
import {
  getConversationAccess,
  type IConversationAccess,
} from '../ports/ConversationAccess.port.js';
import {
  type ConversationRecord,
  type ConversationStore,
  getConversationStore,
} from '../ports/ConversationStore.port.js';
import {
  type Conversations,
  type ConversationView,
  getConversations,
} from '../ports/Conversations.port.js';
import { getSiteMessageLedger, type SiteMessageLedger } from '../ports/SiteMessageLedger.port.js';
import { type AskService, getAskService } from './AskService.js';
import { ASSIST_PURPOSE } from './feature.js';
import { findSiteAskReads, type SiteAskPlace, type SiteAskReads } from './site-ask-reads.js';
import { APPROVED_ACT_PREFIX, siteEventsOf, siteStateOf } from './site-filter.js';
import { SITE_IMAGE_OWNER } from './site-images.js';

export interface SiteAsker {
  readonly sub: string;
  readonly personId: string;
  readonly siteId: string;
}

export interface SiteConversationLimits {
  readonly openPerPerson: number;
  readonly messagesPerPersonPerDay: number;
  readonly messagesPerCustomerPerDay: number;
}

export type SiteLimitReason =
  | 'open_conversations'
  | 'messages_per_person'
  | 'messages_per_customer';

export class SiteConversationLimit extends Error {
  constructor(
    readonly reason: SiteLimitReason,
    readonly retryAt: Date | null,
  ) {
    super(reason);
    this.name = 'SiteConversationLimit';
  }
}

export class SiteMessageReused extends Error {}

export class SiteConversationRefused extends Error {
  constructor(readonly status: 404 | 503) {
    super(status === 404 ? 'Not found.' : 'Not available right now.');
    this.name = 'SiteConversationRefused';
  }
}

export interface SiteConversationsDeps {
  store: () => ConversationStore;
  ask: () => Pick<AskService, 'open' | 'conversationOf'>;
  conversations: () => Pick<Conversations, 'deliver' | 'answer' | 'close'>;
  access: () => Pick<IConversationAccess, 'canRead'>;
  log: () => IAgentSessionLog;
  reads: () => Pick<SiteAskReads, 'startOf'> | undefined;
  ledger: () => SiteMessageLedger;
  attachments: () => Pick<Attachments, 'ownersOf' | 'read'>;
  limits: () => Promise<SiteConversationLimits>;
  undo: (
    conv: ConversationView,
    sub: string,
    source: { refId: string; seq: number },
  ) => Promise<unknown>;
  now?: () => Date;
}

const LIST_MAX = 50;
const STATE_WINDOW = 50;
const SCAN_PAGE = 500;

function refField(ref: unknown, name: string): string | null {
  if (ref === null || typeof ref !== 'object') return null;
  const value = new Map<string, unknown>(Object.entries(ref)).get(name);
  return typeof value === 'string' && value !== '' ? value : null;
}

function subjectOf(ref: unknown): SiteConversationSubject | null {
  const kind = refField(ref, 'kind');
  const id = refField(ref, 'subjectId');
  if (kind === 'product') return { kind: 'product' };
  if (id === null) return null;
  if (kind === 'area') return { kind: 'area', id };
  if (kind === 'work_item' || kind === 'idea') return { kind: 'request', id };
  return null;
}

const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

function nextDay(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1));
}

export class SiteConversations {
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly now: () => Date;

  constructor(private readonly deps: SiteConversationsDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private locked<T>(customerId: string, run: () => Promise<T>): Promise<T> {
    const before = this.chains.get(customerId) ?? Promise.resolve();
    const mine = before.then(run);
    const tail = Promise.allSettled([mine]);
    this.chains.set(customerId, tail);
    void tail.then(() => {
      if (this.chains.get(customerId) === tail) this.chains.delete(customerId);
    });
    return mine;
  }

  private matchOf(asker: SiteAsker, place: SiteAskPlace, ref: Record<string, string> = {}) {
    return {
      purpose: ASSIST_PURPOSE,
      customerId: place.customerId,
      openedBy: asker.sub,
      ref: { siteId: asker.siteId, ...ref },
    };
  }

  private isOwn(
    row: Pick<ConversationRecord, 'ref' | 'openedBy' | 'customerId' | 'purpose'>,
    asker: SiteAsker,
    place: SiteAskPlace,
  ): boolean {
    return (
      row.purpose === ASSIST_PURPOSE &&
      row.openedBy === asker.sub &&
      row.customerId === place.customerId &&
      askSiteOf(row.ref) === asker.siteId &&
      refField(row.ref, 'siteProductId') === place.productId
    );
  }

  private async readable(conv: ConversationView, asker: SiteAsker): Promise<boolean> {
    const decision = await this.deps.access().canRead(person(asker.sub), conv);
    if (decision.ok) return true;
    if (decision.code === 'UNAVAILABLE') throw new SiteConversationRefused(503);
    return false;
  }

  private async owned(
    asker: SiteAsker,
    place: SiteAskPlace,
    id: string,
  ): Promise<ConversationView> {
    const conv = await this.deps.ask().conversationOf(id);
    if (conv === null || !this.isOwn(conv, asker, place) || !(await this.readable(conv, asker)))
      throw new SiteConversationRefused(404);
    return conv;
  }

  private async stateOf(conv: Pick<ConversationView, 'sessionKey' | 'state'>) {
    if (conv.state === 'closed') return 'ended' satisfies SiteConversationState;
    const latest = await this.deps.log().readLatest(conv.sessionKey, STATE_WINDOW);
    return siteStateOf(latest, false);
  }

  private async shown(
    row: ConversationRecord,
    sessionKey: string,
  ): Promise<SiteConversation | null> {
    const subject = subjectOf(row.ref);
    if (subject === null) return null;
    return {
      id: row.id,
      subject,
      title: refField(row.ref, 'name') ?? '',
      state: await this.stateOf({ sessionKey, state: row.state }),
      startedAt: row.createdAt.toISOString(),
      lastActivityAt: row.lastActivityAt.toISOString(),
    };
  }

  private async shownById(id: string, sessionKey: string): Promise<SiteConversation> {
    const row = await this.deps.store().get(id);
    const shown = row === null ? null : await this.shown(row, sessionKey);
    if (shown === null) throw new SiteConversationRefused(404);
    return shown;
  }

  async open(
    asker: SiteAsker,
    place: SiteAskPlace,
    subject: SiteConversationSubject,
  ): Promise<SiteConversation> {
    const start = await this.deps.reads()?.startOf(place, asker.personId, subject);
    if (start === undefined || start === null) throw new SiteConversationRefused(404);
    const view = await this.locked(place.customerId, async () => {
      const own = { kind: start.kind, subjectId: start.subjectId, siteProductId: place.productId };
      const existing = await this.deps.store().findOpen(this.matchOf(asker, place, own));
      if (existing === null) {
        const { openPerPerson } = await this.deps.limits();
        const open = await this.deps.store().countOpen(this.matchOf(asker, place));
        if (open >= openPerPerson) throw new SiteConversationLimit('open_conversations', null);
      }
      return this.deps.ask().open({ ...start, siteProductId: place.productId }, asker.sub);
    });
    return this.shownById(view.id, view.sessionKey);
  }

  async list(asker: SiteAsker, place: SiteAskPlace): Promise<SiteConversation[]> {
    const rows = await this.deps
      .store()
      .listOf(this.matchOf(asker, place, { siteProductId: place.productId }), LIST_MAX);
    const out: SiteConversation[] = [];
    for (const row of rows) {
      const conv = await this.deps.ask().conversationOf(row.id);
      if (conv === null || !(await this.readable(conv, asker))) continue;
      const shown = await this.shown(row, conv.sessionKey);
      if (shown !== null) out.push(shown);
    }
    return out;
  }

  async message(
    asker: SiteAsker,
    place: SiteAskPlace,
    id: string,
    input: { clientId: string; text: string },
  ): Promise<'sent' | 'duplicate'> {
    const conv = await this.owned(asker, place, id);
    const counted = await this.locked(place.customerId, async () => {
      const ledger = this.deps.ledger();
      const digest = sha256(input.text);
      const duplicate = async () => {
        const saved = await ledger.digestOf(id, input.clientId);
        if (saved === null) return false;
        if (saved !== digest) throw new SiteMessageReused();
        return true;
      };
      if (await duplicate()) return false;
      const at = this.now();
      const day = dayOf(at);
      const limits = await this.deps.limits();
      if ((await ledger.countOfPerson(asker.sub, day)) >= limits.messagesPerPersonPerDay)
        throw new SiteConversationLimit('messages_per_person', nextDay(at));
      if ((await ledger.countOfCustomer(place.customerId, day)) >= limits.messagesPerCustomerPerDay)
        throw new SiteConversationLimit('messages_per_customer', nextDay(at));
      const added = await ledger.add({
        digest,
        conversationId: id,
        clientId: input.clientId,
        personSub: asker.sub,
        customerId: place.customerId,
        day,
      });
      if (!added && !(await duplicate())) throw new SiteConversationRefused(503);
      return added;
    });
    if (!counted) return 'duplicate';
    try {
      const outcome = await this.deps.conversations().deliver(conv.sessionKey, {
        text: input.text,
        by: asker.sub,
        localId: input.clientId,
      });
      return outcome === 'duplicate' ? 'duplicate' : 'sent';
    } catch (error) {
      await this.deps.ledger().remove(id, input.clientId);
      throw error;
    }
  }

  async answer(
    asker: SiteAsker,
    place: SiteAskPlace,
    id: string,
    input: { questionId: string; answers: readonly SiteAnswer[] },
  ): Promise<void> {
    const conv = await this.owned(asker, place, id);
    const answers = input.answers.map((given) => ({
      questionId: given.questionId,
      ...(given.choiceId !== undefined && { optionId: given.choiceId }),
      ...(given.text !== undefined && { text: given.text }),
    }));
    await this.deps.conversations().answer(conv.sessionKey, input.questionId, answers, asker.sub);
  }

  async events(
    asker: SiteAsker,
    place: SiteAskPlace,
    id: string,
    after: number,
  ): Promise<SiteConversationEvents> {
    const conv = await this.owned(asker, place, id);
    const stored = await this.deps
      .log()
      .readSince(conv.sessionKey, after, SITE_CONVERSATION_EVENTS_PAGE);
    return {
      events: siteEventsOf(stored),
      cursor: stored.at(-1)?.seq ?? after,
      more: stored.length === SITE_CONVERSATION_EVENTS_PAGE,
      state: await this.stateOf(conv),
    };
  }

  async decide(
    asker: SiteAsker,
    place: SiteAskPlace,
    id: string,
    proposalId: string,
    decision: 'approve' | 'reject',
  ): Promise<boolean> {
    const conv = await this.owned(asker, place, id);
    const decided = await decideConversationCard(conv, asker.sub, proposalId, decision);
    return decided.changed;
  }

  private async actOf(sessionKey: string, refId: string): Promise<SessionEvent | null> {
    let cursor = 0;
    for (;;) {
      const page = await this.deps.log().readSince(sessionKey, cursor, SCAN_PAGE);
      const found = page.find((event) => event.kind === 'act.completed' && event.refId === refId);
      if (found !== undefined) return found;
      const next = page.at(-1)?.seq ?? cursor;
      if (page.length < SCAN_PAGE || next <= cursor) return null;
      cursor = next;
    }
  }

  async undo(asker: SiteAsker, place: SiteAskPlace, id: string, proposalId: string): Promise<void> {
    const conv = await this.owned(asker, place, id);
    const refId = `${APPROVED_ACT_PREFIX}${proposalId}`;
    const act = await this.actOf(conv.sessionKey, refId);
    if (act === null) throw new SiteConversationRefused(404);
    await this.deps.undo(conv, asker.sub, { refId, seq: act.seq });
  }

  async image(
    asker: SiteAsker,
    place: SiteAskPlace,
    fileId: string,
  ): Promise<{ file: AttachmentFile; content: Buffer } | null> {
    const owners = await this.deps.attachments().ownersOf(fileId);
    for (const owner of owners) {
      if (owner.kind !== SITE_IMAGE_OWNER) continue;
      const conv = await this.deps.ask().conversationOf(owner.id);
      if (conv === null || !this.isOwn(conv, asker, place)) continue;
      if (!(await this.readable(conv, asker))) continue;
      const read = await this.deps.attachments().read(fileId);
      return read?.file.customerId === place.customerId ? read : null;
    }
    return null;
  }

  async close(asker: SiteAsker, place: SiteAskPlace, id: string): Promise<void> {
    const conv = await this.owned(asker, place, id);
    await this.deps.conversations().close(conv.id, asker.sub);
  }
}

export function siteConversationsFromPorts(): SiteConversations {
  return new SiteConversations({
    store: getConversationStore,
    ask: getAskService,
    conversations: getConversations,
    access: getConversationAccess,
    log: getAgentSessionLog,
    reads: findSiteAskReads,
    ledger: getSiteMessageLedger,
    attachments: getAttachments,
    limits: async () => {
      const settings = getSettings();
      const [openPerPerson, messagesPerPersonPerDay, messagesPerCustomerPerDay] = await Promise.all(
        [
          settings.get(ASK_SITE_OPEN_PER_PERSON),
          settings.get(ASK_SITE_MESSAGES_PER_PERSON_PER_DAY),
          settings.get(ASK_SITE_MESSAGES_PER_CUSTOMER_PER_DAY),
        ],
      );
      return { openPerPerson, messagesPerPersonPerDay, messagesPerCustomerPerDay };
    },
    undo: undoConversationAct,
  });
}

let implementation: SiteConversations | undefined;

export function registerSiteConversations(owner: SiteConversations): void {
  implementation = owner;
}

export function getSiteConversations(): SiteConversations {
  if (!implementation) throw new Error('SiteConversations not wired');
  return implementation;
}

export function resetSiteConversations(): void {
  implementation = undefined;
}
