import type { SessionEvent } from '@rogo/api-schemas';
import type { SiteReplyLength } from '@rogo/site-api';
import {
  SITE_CONVERSATION_EVENTS_PAGE,
  type SiteAnswer,
  type SiteConversation,
  type SiteConversationEvents,
  type SiteConversationFile,
  type SiteConversationState,
  type SiteConversationSubject,
  type SiteFile,
  type SiteThreadFile,
  type SiteViewing,
} from '@rogo/site-api';
import { z } from 'zod';
import { getLogger } from '../../../logger.js';
import {
  ASK_SITE_MESSAGES_PER_CUSTOMER_PER_DAY,
  ASK_SITE_MESSAGES_PER_PERSON_PER_DAY,
  ASK_SITE_OPEN_PER_PERSON,
} from '../../../platform/core/domain/settings/ask.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import { SiteSettings } from '../../../platform/core/site-settings/SiteSettings.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { person } from '../../../shared/core/domain/actor.js';
import { askSiteOf } from '../../../shared/core/domain/ask-access.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import {
  type AttachmentFile,
  type Attachments,
  getAttachments,
  inConversation,
  inSomeConversation,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { undoConversationAct } from '../conversations/acts.js';
import { decideConversationCard } from '../conversations/card-decision.js';
import { getAgentSessionLog, type IAgentSessionLog } from '../ports/AgentSessionLog.port.js';
import {
  getConversationAccess,
  type IConversationAccess,
} from '../ports/ConversationAccess.port.js';
import {
  type ConversationPosition,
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
import {
  filesOf,
  findSiteFiles,
  SiteFileRefused,
  type SiteFiles,
  threadFileIdsOf,
  threadFilesOf,
} from './site-files.js';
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

const REFUSALS = new Map<403 | 404 | 503, string>([
  [403, 'You are not allowed to do that.'],
  [404, 'Not found.'],
  [503, 'Not available right now.'],
]);

export class SiteConversationRefused extends Error {
  constructor(readonly status: 403 | 404 | 503) {
    super(REFUSALS.get(status));
    this.name = 'SiteConversationRefused';
  }
}

export interface SiteConversationsDeps {
  store: () => ConversationStore;
  ask: () => Pick<AskService, 'open' | 'conversationOf'>;
  conversations: () => Pick<Conversations, 'deliver' | 'answer' | 'close' | 'interrupt'>;
  warn?: (message: string, fields: Record<string, unknown>) => void;
  access: () => Pick<IConversationAccess, 'canRead'>;
  log: () => IAgentSessionLog;
  reads: () => Pick<SiteAskReads, 'startOf' | 'labelOf'> | undefined;
  ledger: () => SiteMessageLedger;
  attachments: () => Pick<Attachments, 'ownersOf' | 'read' | 'get' | 'getMany' | 'upload'>;
  files: () => Pick<SiteFiles, 'check'> | undefined;
  limits: () => Promise<SiteConversationLimits>;
  replyLength?: (personId: string, customerId: string) => Promise<SiteReplyLength>;
  undo: (
    conv: ConversationView,
    sub: string,
    source: { refId: string; seq: number },
    viewer: Viewer,
  ) => Promise<unknown>;
  now?: () => Date;
}

const LIST_MAX = 50;

export function positionCursor({ lastActivityAt, createdAt, id }: ConversationPosition): string {
  return Buffer.from(
    [lastActivityAt.toISOString(), createdAt.toISOString(), id].join('|'),
  ).toString('base64url');
}

const positionSchema = z.tuple([z.iso.datetime(), z.iso.datetime(), z.string().min(1).max(100)]);

export function positionOf(cursor: string): ConversationPosition | null {
  const parsed = positionSchema.safeParse(
    Buffer.from(cursor, 'base64url').toString('utf8').split('|'),
  );
  if (!parsed.success) return null;
  const [lastActivityAt, createdAt, id] = parsed.data;
  return { lastActivityAt: new Date(lastActivityAt), createdAt: new Date(createdAt), id };
}
const CURRENT_KIND = 'product';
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

const byText = (a: string, b: string): number => a.localeCompare(b);

const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

function siteFileOf(file: AttachmentFile): SiteFile {
  return {
    id: file.id,
    name: file.filename,
    contentType: file.contentType,
    bytes: file.bytes,
    createdAt: file.createdAt.toISOString(),
  };
}

export function messageDigest(
  text: string,
  viewing: readonly { kind: string; id: string }[] = [],
  fileIds: readonly string[] = [],
  priority?: 'now' | 'next',
): string {
  if (viewing.length === 0 && fileIds.length === 0 && priority === undefined) return sha256(text);
  return sha256(
    canonicalJson({
      text,
      viewing: viewing.map((entry) => `${entry.kind}:${entry.id}`).toSorted(byText),
      fileIds: [...fileIds].toSorted(byText),
      ...(priority !== undefined && { priority }),
    }),
  );
}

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

  private isCurrent(row: Pick<ConversationRecord, 'ref' | 'state'>, place: SiteAskPlace): boolean {
    return (
      row.state === 'open' &&
      refField(row.ref, 'kind') === CURRENT_KIND &&
      refField(row.ref, 'subjectId') === place.productId
    );
  }

  private currentMatch(asker: SiteAsker, place: SiteAskPlace) {
    return this.matchOf(asker, place, {
      kind: CURRENT_KIND,
      subjectId: place.productId,
      siteProductId: place.productId,
    });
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
    writable = false,
  ): Promise<ConversationView> {
    const conv = await this.deps.ask().conversationOf(id);
    if (conv === null || !this.isOwn(conv, asker, place) || !(await this.readable(conv, asker)))
      throw new SiteConversationRefused(404);
    if (writable && conv.state === 'closed') throw new SiteConversationRefused(404);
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
    place: SiteAskPlace,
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
      current: this.isCurrent(row, place),
      ...(row.name != null && { name: row.name }),
      ...(row.pinnedAt != null && { pinned: true }),
    };
  }

  private async shownById(
    id: string,
    sessionKey: string,
    place: SiteAskPlace,
  ): Promise<SiteConversation> {
    const row = await this.deps.store().get(id);
    const shown = row === null ? null : await this.shown(row, sessionKey, place);
    if (shown === null) throw new SiteConversationRefused(404);
    return shown;
  }

  private async closeOthers(asker: SiteAsker, place: SiteAskPlace, keep: string): Promise<void> {
    const rows = await this.deps
      .store()
      .listOf(this.matchOf(asker, place, { siteProductId: place.productId }), LIST_MAX);
    for (const row of rows) {
      if (row.id === keep || row.state !== 'open') continue;
      try {
        await this.deps.conversations().close(row.id, asker.sub);
      } catch (error) {
        this.deps.warn?.('site_conversations.close_earlier_failed', {
          err: error,
          conversationId: row.id,
        });
      }
    }
  }

  async current(asker: SiteAsker, place: SiteAskPlace, viewer: Viewer): Promise<SiteConversation> {
    const start = await this.deps
      .reads()
      ?.startOf(place, asker.personId, { kind: CURRENT_KIND }, viewer);
    if (start === undefined || start === null) throw new SiteConversationRefused(404);
    const view = await this.locked(place.customerId, async () => {
      const opened = await this.deps
        .ask()
        .open({ ...start, siteProductId: place.productId }, asker.sub);
      await this.closeOthers(asker, place, opened.id);
      return opened;
    });
    return this.shownById(view.id, view.sessionKey, place);
  }

  async next(asker: SiteAsker, place: SiteAskPlace, viewer: Viewer): Promise<SiteConversation> {
    const start = await this.deps
      .reads()
      ?.startOf(place, asker.personId, { kind: CURRENT_KIND }, viewer);
    if (start === undefined || start === null) throw new SiteConversationRefused(404);
    const view = await this.locked(place.customerId, async () => {
      const shown = await this.deps.store().findOpen(this.currentMatch(asker, place));
      if (shown !== null) await this.deps.conversations().close(shown.id, asker.sub);
      const opened = await this.deps
        .ask()
        .open({ ...start, siteProductId: place.productId }, asker.sub);
      await this.closeOthers(asker, place, opened.id);
      return opened;
    });
    return this.shownById(view.id, view.sessionKey, place);
  }

  async open(
    asker: SiteAsker,
    place: SiteAskPlace,
    subject: SiteConversationSubject,
    viewer: Viewer,
  ): Promise<SiteConversation> {
    const current = await this.deps.store().findOpen(this.currentMatch(asker, place));
    if (current?.sessionKey) {
      const conv = await this.deps.ask().conversationOf(current.id);
      if (conv !== null && (await this.readable(conv, asker)))
        return this.shownById(conv.id, conv.sessionKey, place);
    }
    const start = await this.deps.reads()?.startOf(place, asker.personId, subject, viewer);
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
    return this.shownById(view.id, view.sessionKey, place);
  }

  async list(asker: SiteAsker, place: SiteAskPlace): Promise<SiteConversation[]> {
    const { conversations } = await this.page(asker, place);
    return conversations;
  }

  async page(
    asker: SiteAsker,
    place: SiteAskPlace,
    after?: ConversationPosition,
    q?: string,
  ): Promise<{
    conversations: SiteConversation[];
    older: string | null;
    pinned?: SiteConversation[];
  }> {
    const match = this.matchOf(asker, place, { siteProductId: place.productId });
    const rows = await this.deps.store().listOf(match, LIST_MAX, after, q);
    const last = rows.at(-1);
    const older = rows.length === LIST_MAX && last !== undefined ? positionCursor(last) : null;
    const conversations = await this.visibleOf(asker, place, rows);
    if (after !== undefined) return { conversations, older };
    const pinned = await this.visibleOf(
      asker,
      place,
      await this.deps.store().pinnedOf(match, LIST_MAX, q),
    );
    return { conversations, older, ...(pinned.length > 0 && { pinned }) };
  }

  async update(
    asker: SiteAsker,
    place: SiteAskPlace,
    id: string,
    change: { name?: string | null | undefined; pinned?: boolean | undefined },
  ): Promise<SiteConversation> {
    const conv = await this.owned(asker, place, id);
    const store = this.deps.store();
    if (change.name !== undefined) await store.rename(conv.id, change.name);
    if (change.pinned !== undefined) await store.pin(conv.id, change.pinned ? this.now() : null);
    return this.shownById(conv.id, conv.sessionKey, place);
  }

  private async visibleOf(
    asker: SiteAsker,
    place: SiteAskPlace,
    rows: readonly ConversationRecord[],
  ): Promise<SiteConversation[]> {
    const out: SiteConversation[] = [];
    for (const row of rows) {
      const conv = await this.deps.ask().conversationOf(row.id);
      if (conv === null || !(await this.readable(conv, asker))) continue;
      const shown = await this.shown(row, conv.sessionKey, place);
      if (shown !== null) out.push(shown);
    }
    return out;
  }

  private async viewingOf(
    asker: SiteAsker,
    place: SiteAskPlace,
    viewing: readonly SiteViewing[],
    viewer: Viewer,
  ): Promise<{ kind: 'area' | 'request'; id: string; label: string }[]> {
    const reads = this.deps.reads();
    const unique = [
      ...new Map(viewing.map((entry) => [`${entry.kind}:${entry.id}`, entry])).values(),
    ];
    const out: { kind: 'area' | 'request'; id: string; label: string }[] = [];
    for (const entry of unique) {
      const start = await reads?.startOf(place, asker.personId, entry, viewer);
      const label =
        start === undefined || start === null
          ? null
          : await reads?.labelOf(place, asker.personId, entry, viewer);
      if (label === undefined || label === null) throw new SiteConversationRefused(404);
      out.push({ kind: entry.kind, id: entry.id, label });
    }
    return out;
  }

  private async checkedFiles(
    conv: ConversationView,
    asker: SiteAsker,
    ids: readonly string[],
  ): Promise<void> {
    if (ids.length === 0) return;
    const files = this.deps.files();
    if (files === undefined) throw new SiteConversationRefused(503);
    try {
      await files.check(conv, asker.sub, ids);
    } catch (error) {
      if (error instanceof SiteFileRefused) throw new SiteConversationRefused(404);
      throw error;
    }
  }

  private async withFiles(stored: readonly SessionEvent[]) {
    const events = siteEventsOf(stored);
    const idsOf = new Map<string, readonly string[]>();
    for (const event of stored) {
      if (event.kind === 'owner.text' && (event.attachmentIds?.length ?? 0) > 0)
        idsOf.set(event.id, event.attachmentIds ?? []);
    }
    if (idsOf.size === 0) return events;
    const found = await this.deps.attachments().getMany([...idsOf.values()].flat());
    const byId = new Map(found.map((file) => [file.id, siteFileOf(file)]));
    return events.map((event) => {
      const ids = event.type === 'message' ? idsOf.get(event.id) : undefined;
      if (ids === undefined) return event;
      return { ...event, files: ids.flatMap((fileId) => byId.get(fileId) ?? []) };
    });
  }

  async upload(
    asker: SiteAsker,
    place: SiteAskPlace,
    upload: { name: string; contentType: string; content: Buffer },
  ): Promise<SiteFile> {
    const file = await this.deps.attachments().upload(person(asker.sub), {
      customerId: place.customerId,
      filename: upload.name,
      contentType: upload.contentType,
      content: upload.content,
    });
    return siteFileOf(file);
  }

  async files(asker: SiteAsker, place: SiteAskPlace): Promise<SiteConversationFile[]> {
    const current = await this.deps.store().findOpen(this.currentMatch(asker, place));
    if (current === null) return [];
    const conv = await this.deps.ask().conversationOf(current.id);
    if (conv === null || !this.isOwn(conv, asker, place) || !(await this.readable(conv, asker)))
      return [];
    const stored: SessionEvent[] = [];
    let cursor = 0;
    for (;;) {
      const page = await this.deps.log().readSince(conv.sessionKey, cursor, SCAN_PAGE);
      stored.push(...page);
      const next = page.at(-1)?.seq ?? cursor;
      if (page.length < SCAN_PAGE || next <= cursor) break;
      cursor = next;
    }
    return filesOf(siteEventsOf(stored));
  }

  async threadFiles(asker: SiteAsker, place: SiteAskPlace, id: string): Promise<SiteThreadFile[]> {
    const conv = await this.owned(asker, place, id);
    const stored: SessionEvent[] = [];
    let cursor = 0;
    for (;;) {
      const page = await this.deps.log().readSince(conv.sessionKey, cursor, SCAN_PAGE);
      stored.push(...page);
      const next = page.at(-1)?.seq ?? cursor;
      if (page.length < SCAN_PAGE || next <= cursor) break;
      cursor = next;
    }
    const events = await this.withFiles(stored);
    const ids = [...new Set(threadFileIdsOf(events))];
    const found = ids.length === 0 ? [] : await this.deps.attachments().getMany(ids);
    const byId = new Map(
      found.filter((file) => file.customerId === place.customerId).map((file) => [file.id, file]),
    );
    return threadFilesOf(events, byId);
  }

  async threadFile(
    asker: SiteAsker,
    place: SiteAskPlace,
    id: string,
    fileId: string,
  ): Promise<{ file: AttachmentFile; content: Buffer } | null> {
    const conv = await this.owned(asker, place, id);
    const owners = await this.deps.attachments().ownersOf(fileId);
    const ofThread =
      inConversation(owners, conv.id, fileId) ||
      owners.some((owner) => owner.kind === SITE_IMAGE_OWNER && owner.id === conv.id);
    if (!ofThread) return null;
    const read = await this.deps.attachments().read(fileId);
    return read?.file.customerId === place.customerId ? read : null;
  }

  async message(
    asker: SiteAsker,
    place: SiteAskPlace,
    id: string,
    input: {
      clientId: string;
      text: string;
      viewing?: readonly SiteViewing[] | undefined;
      fileIds?: readonly string[] | undefined;
      priority?: 'now' | 'next' | undefined;
    },
    viewer: Viewer,
  ): Promise<'sent' | 'duplicate'> {
    const conv = await this.owned(asker, place, id, true);
    const viewing = await this.viewingOf(asker, place, input.viewing ?? [], viewer);
    const length = await this.replyLengthOf(asker, place);
    const replyLength = length === 'normal' ? undefined : length;
    const fileIds = [...new Set(input.fileIds)];
    await this.checkedFiles(conv, asker, fileIds);
    const counted = await this.locked(place.customerId, async () => {
      const ledger = this.deps.ledger();
      const digest = messageDigest(input.text, viewing, fileIds, input.priority);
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
        ...((viewing.length > 0 || replyLength !== undefined) && {
          context: {
            ...(viewing.length > 0 && { viewing }),
            ...(replyLength !== undefined && { replyLength }),
          },
        }),
        ...(fileIds.length > 0 && { attachmentIds: fileIds }),
        ...(input.priority !== undefined && { priority: input.priority }),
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
    const conv = await this.owned(asker, place, id, true);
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
      events: await this.withFiles(stored),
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
    viewer: Viewer,
  ): Promise<boolean> {
    const conv = await this.owned(asker, place, id, true);
    const decided = await decideConversationCard(conv, asker.sub, proposalId, decision, viewer);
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

  async undo(
    asker: SiteAsker,
    place: SiteAskPlace,
    id: string,
    proposalId: string,
    viewer: Viewer,
  ): Promise<void> {
    const conv = await this.owned(asker, place, id, true);
    const refId = `${APPROVED_ACT_PREFIX}${proposalId}`;
    const act = await this.actOf(conv.sessionKey, refId);
    if (act === null) throw new SiteConversationRefused(404);
    await this.deps.undo(conv, asker.sub, { refId, seq: act.seq }, viewer);
  }

  async file(
    asker: SiteAsker,
    place: SiteAskPlace,
    fileId: string,
  ): Promise<{ file: AttachmentFile; content: Buffer } | null> {
    const owners = await this.deps.attachments().ownersOf(fileId);
    const ids = owners.flatMap((owner) => (owner.kind === SITE_IMAGE_OWNER ? [owner.id] : []));
    if (inSomeConversation(owners)) {
      const rows = await this.deps
        .store()
        .listOf(this.matchOf(asker, place, { siteProductId: place.productId }), LIST_MAX);
      for (const row of rows) if (inConversation(owners, row.id, fileId)) ids.push(row.id);
    }
    for (const id of ids) {
      const conv = await this.deps.ask().conversationOf(id);
      if (conv === null || !this.isOwn(conv, asker, place)) continue;
      if (!(await this.readable(conv, asker))) continue;
      const read = await this.deps.attachments().read(fileId);
      return read?.file.customerId === place.customerId ? read : null;
    }
    return null;
  }

  private async replyLengthOf(asker: SiteAsker, place: SiteAskPlace): Promise<SiteReplyLength> {
    try {
      return (await this.deps.replyLength?.(asker.personId, place.customerId)) ?? 'normal';
    } catch (error) {
      this.deps.warn?.('site_conversation.reply_length_unread', { err: error });
      return 'normal';
    }
  }

  async stop(asker: SiteAsker, place: SiteAskPlace, id: string): Promise<void> {
    const conv = await this.owned(asker, place, id, true);
    await this.deps.conversations().interrupt({ kind: 'person', sub: asker.sub }, conv.sessionKey);
  }

  async close(asker: SiteAsker, place: SiteAskPlace, id: string): Promise<void> {
    const conv = await this.owned(asker, place, id);
    if (this.isCurrent(conv, place)) throw new SiteConversationRefused(403);
    await this.deps.conversations().close(conv.id, asker.sub);
  }
}

export function siteConversationsFromPorts(): SiteConversations {
  return new SiteConversations({
    store: getConversationStore,
    ask: getAskService,
    conversations: getConversations,
    warn: (message, fields) => {
      getLogger().warn(fields, message);
    },
    access: getConversationAccess,
    log: getAgentSessionLog,
    reads: findSiteAskReads,
    ledger: getSiteMessageLedger,
    attachments: getAttachments,
    files: findSiteFiles,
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
    replyLength: async (personId, customerId) => {
      const settings = await new SiteSettings().conversation(personId, customerId);
      return settings.replyLength ?? 'normal';
    },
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
