import { DomainError } from '../../../shared/core/domain/errors.js';
import type { TicketBoardConnection } from './TicketBoardConnections.port.js';

export type BoardAccess = Pick<
  TicketBoardConnection,
  | 'id'
  | 'ticketsBoardId'
  | 'developmentBoardId'
  | 'columns'
  | 'tokenSealed'
  | 'closedLabels'
  | 'triageLabels'
>;

export type TicketBoardFailure =
  | 'no_token'
  | 'refused'
  | 'rate_limited'
  | 'unavailable'
  | 'timeout'
  | 'invalid_reply'
  | 'TICKET_NOT_ON_BOARD'
  | 'rejected_value'
  | 'not_found';

export interface TicketBoardFailureDetails {
  readonly operation?: string;
  readonly operationId?: string;
  readonly connectionId?: string;
  readonly boardId?: string;
  readonly itemId?: string;
  readonly itemIds?: readonly string[];
  readonly columnIds?: readonly string[];
  readonly columnId?: string;
  readonly providerRequestId?: string;
  readonly errorCode?: string;
  readonly retry?: number;
}

export class TicketBoardError extends DomainError {
  constructor(
    readonly category: TicketBoardFailure,
    message: string,
    readonly details: TicketBoardFailureDetails = {},
  ) {
    super(message);
    this.name = 'TicketBoardError';
  }
}

export const boardFailures: ReadonlySet<TicketBoardFailure> = new Set([
  'no_token',
  'refused',
  'rate_limited',
  'unavailable',
  'timeout',
]);

export function stopsBoard(error: unknown): boolean {
  return error instanceof TicketBoardError && boardFailures.has(error.category);
}

export interface DiscoveredColumn {
  readonly id: string;
  readonly title: string;
  readonly type: string;
  readonly targetBoardIds: readonly string[];
  readonly partnerColumnId: string | null;
  readonly labels: readonly string[];
}

export interface DiscoveredBoard {
  readonly groups: readonly { id: string; name: string }[];
  readonly id: string;
  readonly name: string;
  readonly columns: readonly DiscoveredColumn[];
  readonly users: readonly { id: string; name: string }[];
  readonly items: readonly {
    id: string;
    name: string;
    description: string;
    moduleItemIds: readonly string[];
    status: string | null;
  }[];
}

export interface TicketCandidate {
  readonly id: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;

  readonly status: string | null;
}

export interface TicketCandidates {
  readonly candidates: TicketCandidate[];
  readonly skipped: {
    id: string;
    updatedAt: Date;
    reason: 'before_cutoff' | 'status' | 'parent';
  }[];
  readonly pages: number;
  readonly truncated: boolean;
}

export function ticketCandidates(
  items: readonly (TicketCandidate & Pick<Ticket, 'parentChecked' | 'childCount'>)[],
  since: Date,
  pages: number,
  truncated: boolean,
): TicketCandidates {
  const report: TicketCandidates = { candidates: [], skipped: [], pages, truncated };
  for (const item of items) {
    const { id, updatedAt, createdAt, status } = item;
    if (createdAt <= since) report.skipped.push({ id, updatedAt, reason: 'before_cutoff' });
    else if (!isInitialStatus(status)) report.skipped.push({ id, updatedAt, reason: 'status' });
    else if (isLeafTicket(item)) report.candidates.push({ id, updatedAt, createdAt, status });
    else report.skipped.push({ id, updatedAt, reason: 'parent' });
  }
  report.candidates.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return report;
}

export interface TicketField {
  readonly title: string;
  readonly text: string;
}

export function isLeafTicket(ticket: Pick<Ticket, 'parentChecked' | 'childCount'>) {
  return !ticket.parentChecked && ticket.childCount === 0;
}
export function isInitialStatus(status: string | null) {
  return !status || status === 'Not Started';
}
export interface Ticket {
  readonly parent: { readonly id: string; readonly name: string } | null;
  readonly parentChecked: boolean;
  readonly childCount: number;
  readonly productItemIds: readonly string[];
  readonly severity: string | null;
  readonly reporterId: string | null;
  readonly moduleItemIds: readonly string[];
  readonly devItemIds: readonly string[];
  readonly type: string | null;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly creatorId: string | null;
  readonly reporter: readonly TicketField[];
  readonly attachments: readonly TicketAttachment[];

  readonly status: string | null;
  readonly createdAt: Date;
}

export interface TicketAttachment {
  readonly id: string;
  readonly name: string;
  readonly extension: string;
  readonly size: number | null;
}

export interface TicketAttachmentContent {
  readonly name: string;
  readonly extension: string;
  readonly content: Buffer;
}

export const TICKET_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

export interface TicketUpdate {
  readonly marker: string | null;
  readonly id: string;
  readonly authorId: string | null;
  readonly createdAt: Date;
  readonly text: string;
}

export interface TicketsRead {
  readonly tickets: ReadonlyMap<string, Ticket>;
  readonly elsewhere: ReadonlySet<string>;
}
export function ticketFrom(read: TicketsRead, id: string): Ticket | null {
  if (read.elsewhere.has(id))
    throw new TicketBoardError('TICKET_NOT_ON_BOARD', 'Ticket is not on this board.');
  return read.tickets.get(id) ?? null;
}
export interface UpdatesAsk {
  readonly itemId: string;
  readonly at: Date;
}

export interface DevItem {
  readonly parentId: string | null;
  readonly parentChecked: boolean;
  readonly moduleItemIds: readonly string[];
  readonly status: string | null;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly type: string | null;
  readonly ticketIds: readonly string[];
}

export interface SubitemDraft {
  readonly description?: string;
  readonly status?: string;
  readonly productItemId?: string;
  readonly name: string;
  readonly ownerId: string;
  readonly moduleItemId: string;
  readonly type: string | null;
}
export interface Subitem {
  readonly id: string;
  readonly creatorId: string | null;
  readonly createdAt: Date;
}
export interface LinkDelta {
  readonly add: readonly string[];
  readonly remove: readonly string[];
}
export function changedLinks(existing: readonly string[], delta: LinkDelta) {
  const links = new Set(existing);
  for (const id of delta.remove) links.delete(id);
  for (const id of delta.add) links.add(id);
  return links.size === existing.length && existing.every((id) => links.has(id))
    ? null
    : [...links];
}
export function withMarker(body: string, operationId: string) {
  return `${body}\n[rogo:${operationId}]`;
}
export function markerOf(text: string) {
  return /\[rogo:([^\]\r\n]+)\]\s*$/.exec(text)?.[1] ?? null;
}
export type ItemValues =
  | {
      readonly on: 'ticket';
      readonly productItemIds?: readonly string[];
      readonly severity?: string;
      readonly status?: string;
      readonly moduleItemId?: string;
      readonly moduleItemIds?: readonly string[];
      readonly type?: string;
    }
  | { readonly on: 'devItem'; readonly status?: string };
export interface PostedComment {
  readonly id: string;
  readonly createdAt: Date;
}

export type DevelopmentItemState = 'active' | 'archived' | 'deleted' | 'unavailable';

export interface TicketBoards {
  developmentItemState(conn: BoardAccess, id: string): Promise<DevelopmentItemState>;
  discover(token: string, boardIds: readonly string[]): Promise<DiscoveredBoard[]>;
  me(conn: BoardAccess): Promise<{ id: string }>;
  candidates(conn: BoardAccess, since: Date): Promise<TicketCandidates>;
  ticket(conn: BoardAccess, id: string): Promise<Ticket | null>;
  ticketsRead(conn: BoardAccess, ids: readonly string[]): Promise<TicketsRead>;
  ticketsUnder(conn: BoardAccess, parentId: string, limit: number): Promise<Ticket[]>;
  attachment(
    conn: BoardAccess,
    ticketId: string,
    attachmentId: string,
  ): Promise<TicketAttachmentContent | null>;
  updatesSince(conn: BoardAccess, itemId: string, at: Date): Promise<TicketUpdate[]>;
  updatesSinceEach(
    conn: BoardAccess,
    asks: readonly UpdatesAsk[],
  ): Promise<ReadonlyMap<string, TicketUpdate[]>>;
  openDevItems(conn: BoardAccess): Promise<DevItem[]>;
  itemStatuses(conn: BoardAccess, ids: readonly string[]): Promise<Map<string, string | null>>;
  itemsCreatedSince(conn: BoardAccess, groupId: string, since: Date): Promise<Subitem[]>;
  createItem(
    conn: BoardAccess,
    draft: SubitemDraft,
    groupId: string,
    operationId: string,
  ): Promise<{ id: string }>;
  setTicketText(
    conn: BoardAccess,
    ticketId: string,
    text: { name: string; detail: string },
    operationId: string,
  ): Promise<void>;
  createSubitem(
    conn: BoardAccess,
    parentItemId: string,
    draft: SubitemDraft,
    operationId: string,
  ): Promise<{ id: string }>;
  subitemsOf(conn: BoardAccess, parentItemId: string, since: Date): Promise<Subitem[]>;
  setTicketLinks(
    conn: BoardAccess,
    ticketId: string,
    delta: LinkDelta,
    operationId: string,
  ): Promise<void>;
  setColumns(
    conn: BoardAccess,
    itemId: string,
    values: ItemValues,
    operationId: string,
  ): Promise<void>;
  comment(
    conn: BoardAccess,
    itemId: string,
    body: string,
    mentionUserIds: readonly string[],
    operationId: string,
  ): Promise<PostedComment>;
}

let implementation: TicketBoards | undefined;
export function registerTicketBoards(port: TicketBoards): void {
  implementation = port;
}
export function getTicketBoards(): TicketBoards {
  if (!implementation) throw new Error('TicketBoards not wired');
  return implementation;
}
export function resetTicketBoards(): void {
  implementation = undefined;
}
