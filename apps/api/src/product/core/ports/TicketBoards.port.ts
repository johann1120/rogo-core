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

export class TicketBoardError extends DomainError {
  constructor(
    readonly category: TicketBoardFailure,
    message: string,
  ) {
    super(message);
    this.name = 'TicketBoardError';
  }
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

export interface TicketBoards {
  discover(token: string, boardIds: readonly string[]): Promise<DiscoveredBoard[]>;
  me(conn: BoardAccess): Promise<{ id: string }>;
  candidates(conn: BoardAccess, since: Date): Promise<TicketCandidate[]>;
  ticket(conn: BoardAccess, id: string): Promise<Ticket | null>;
  ticketsUnder(conn: BoardAccess, parentId: string, limit: number): Promise<Ticket[]>;
  attachment(
    conn: BoardAccess,
    ticketId: string,
    attachmentId: string,
  ): Promise<TicketAttachmentContent | null>;
  updatesSince(conn: BoardAccess, itemId: string, at: Date): Promise<TicketUpdate[]>;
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
