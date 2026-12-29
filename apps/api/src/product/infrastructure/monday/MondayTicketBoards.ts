import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getLogger } from '../../../logger.js';
import { historyEvent } from '../../../shared/core/domain/question-history.js';
import type { SecretBox } from '../../../shared/core/domain/secrets.js';
import { withTimeout } from '../../../shared/core/domain/timeout.js';
import type { TicketBoardColumns } from '../../core/ports/TicketBoardConnections.port.js';
import {
  type BoardAccess,
  changedLinks,
  type DevItem,
  type DiscoveredBoard,
  type ItemValues,
  type LinkDelta,
  markerOf,
  type PostedComment,
  type Subitem,
  type SubitemDraft,
  TICKET_ATTACHMENT_MAX_BYTES,
  type Ticket,
  type TicketAttachmentContent,
  TicketBoardError,
  type TicketBoardFailureDetails,
  type TicketBoards,
  type TicketCandidates,
  type TicketsRead,
  type TicketUpdate,
  ticketCandidates,
  ticketFrom,
  type UpdatesAsk,
  withMarker,
} from '../../core/ports/TicketBoards.port.js';
import { readMondayReply } from './monday-reply.js';

export const MONDAY_API_URL = 'https://api.monday.com/v2';
export const MONDAY_API_VERSION = '2026-04';

const PAGE = 100;
const CANDIDATE_PAGES = 20;
const DEV_ITEM_PAGES = 5;
const UPDATES = 100;
const UPDATE_ITEMS = 25;
const RETRY_MAX_SECONDS = 60;
const id = z.union([z.string(), z.number()]).transform(String);
const when = z.string().transform((text, context) => {
  const at = new Date(text);
  if (Number.isNaN(at.getTime())) {
    context.addIssue({ code: 'custom', message: 'not a time' });
    return z.NEVER;
  }
  return at;
});
const columnValue = z.object({
  id: z.string(),
  type: z.string().optional(),
  text: z.string().nullish(),
  column: z.object({ title: z.string() }).optional(),
  checked: z.boolean().nullish(),
  persons_and_teams: z.array(z.object({ id, kind: z.string() })).nullish(),
  linked_item_ids: z.array(id).optional(),
  battery_value: z.array(z.object({ key: id, count: z.number() })).nullish(),
});
type ColumnValue = z.infer<typeof columnValue>;

const meSchema = z.object({ me: z.object({ id }) });
const boardsSchema = z.object({
  boards: z.array(
    z.object({
      id,
      name: z.string(),
      groups: z.array(z.object({ id: z.string(), title: z.string() })),
      columns: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          type: z.string(),
          settings: z.record(z.string(), z.unknown()).nullish(),
        }),
      ),
    }),
  ),
  users: z.array(z.object({ id, name: z.string(), enabled: z.boolean().nullish() })),
});
const columnLabelsSchema = z.object({
  boards: z.array(
    z.object({ columns: z.array(z.object({ id: z.string(), settings: z.unknown() })) }),
  ),
});
const hierarchy = { subitems: z.array(z.object({ id })).nullable() };
const candidateItem = z.object({
  ...hierarchy,
  id,
  created_at: when,
  updated_at: when.nullish(),
  column_values: z.array(columnValue),
});
const devItem = z.object({
  parent_item: z.object({ id }).nullish(),
  id,
  name: z.string(),
  column_values: z.array(columnValue),
});
const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ cursor: z.string().nullish(), items: z.array(item) });
const firstPageOf = <T extends z.ZodType>(item: T) =>
  z.object({ boards: z.array(z.object({ items_page: pageOf(item) })) });
const nextPageOf = <T extends z.ZodType>(item: T) => z.object({ next_items_page: pageOf(item) });
interface Page<T> {
  readonly cursor: string | null;
  readonly items: readonly T[];
}
const ticketSchema = z.object({
  items: z.array(
    z.object({
      ...hierarchy,
      id,
      name: z.string(),
      created_at: when,
      creator_id: id.nullish(),
      parent_item: z.object({ id, name: z.string() }).nullish(),
      column_values: z.array(columnValue),
      board: z.object({ id }),
      assets: z
        .array(
          z.object({
            id,
            name: z.string(),
            file_extension: z.string().nullish(),
            file_size: z.number().nullish(),
          }),
        )
        .nullish(),
    }),
  ),
});
const assetSchema = z.object({
  assets: z.array(z.object({ id, public_url: z.string().nullish() })),
});
const updateRow = z.object({
  id,
  text_body: z.string().nullish(),
  created_at: when,
  creator_id: id.nullish(),
});
const updatesSchema = z.object({
  items: z.array(z.object({ id, updates: z.array(updateRow).nullish() })),
});
const linksSchema = z.object({
  items: z.array(z.object({ id, column_values: z.array(columnValue) })),
});
const itemDetailsSchema = z.object({
  items: z.array(
    z.object({
      id,
      state: z
        .string()
        .nullish()
        .transform((state) =>
          state === 'active' || state === 'archived' || state === 'deleted' ? state : 'unavailable',
        ),
      board: z.object({ id }),
      parent_item: z.object({ id }).nullable(),
      column_values: z.array(columnValue),
    }),
  ),
});
const createdItemSchema = z.object({ create_item: z.object({ id }) });
const recentItem = z.object({
  id,
  group: z.object({ id }).nullable(),
  parent_item: z.object({ id }).nullable(),
  created_at: when,
  creator_id: id.nullish(),
});
const createdSubitemSchema = z.object({ create_subitem: z.object({ id }) });
const subitemsSchema = z.object({
  items: z.array(
    z.object({
      subitems: z
        .array(
          z.object({
            id,
            creator_id: id.nullish(),
            created_at: when,
            parent_item: z.object({ id }).nullish(),
          }),
        )
        .nullish(),
    }),
  ),
});
const changedSchema = z.object({ change_multiple_column_values: z.object({ id }) });
const commentSchema = z.object({ create_update: z.object({ id, created_at: when }) });
const ROLLED_UP = '... on BatteryValue { battery_value { key count } }';
const DEV_FIELDS = `id name parent_item { id } column_values(ids: $cols, capabilities: [CALCULATED]) { id text ... on BoardRelationValue { linked_item_ids } ... on CheckboxValue { checked } ${ROLLED_UP} }`;
const CANDIDATE_FIELDS =
  'id created_at updated_at subitems { id } column_values(ids: $cols) { id text ... on CheckboxValue { checked } }';
const RECENT_FIELDS = 'id group { id } parent_item {id} created_at creator_id';
function ticketHierarchy(item: z.infer<typeof candidateItem>, columns: TicketBoardColumns) {
  return {
    parentChecked: item.column_values.find((v) => v.id === columns.ticketParent)?.checked === true,
    childCount: item.subitems?.length ?? 0,
  };
}

const QUERIES = {
  asset: 'query RogoAsset($ids: [ID!]!) { assets(ids: $ids) { id public_url } }',
  me: 'query RogoMe { me { id } }',
  boards:
    'query RogoBoards($ids: [ID!]) { boards(ids: $ids) { id name groups { id title } columns(capabilities: [null, CALCULATED]) { id title type settings } } users(limit: 1000) { id name enabled } }',
  candidates: `query RogoCandidates($board: [ID!], $limit: Int!, $cols: [String!]) { boards(ids: $board) { items_page(limit: $limit, hierarchy_scope_config:"allItems", query_params: { order_by: [{ column_id: "__creation_log__", direction: desc }] }) { cursor items { ${CANDIDATE_FIELDS} } } } }`,
  candidatesNext: `query RogoCandidatesNext($cursor: String!, $limit: Int!, $cols: [String!]) { next_items_page(cursor: $cursor, limit: $limit) { cursor items { ${CANDIDATE_FIELDS} } } }`,
  ticket:
    'query RogoTicket($ids: [ID!]) { items(ids: $ids, limit: 100) { id name board {id} parent_item { id name } subitems {id} created_at creator_id column_values { id type text column { title } ... on CheckboxValue { checked } ... on BoardRelationValue {linked_item_ids} ... on PeopleValue {persons_and_teams {id kind}} } assets(assets_source: all) { id name file_extension file_size } } }',
  updates:
    'query RogoUpdates($ids: [ID!], $limit: Int!,$page:Int!) { items(ids: $ids, limit: 100) { id updates(limit: $limit,page:$page) { id text_body created_at creator_id } } }',
  devItems: `query RogoDevItems($board: [ID!], $limit: Int!, $cols: [String!]) { boards(ids: $board) { items_page(limit: $limit,hierarchy_scope_config:"allItems") { cursor items { ${DEV_FIELDS} } } } }`,
  devItemsNext: `query RogoDevItemsNext($cursor: String!, $limit: Int!, $cols: [String!]) { next_items_page(cursor: $cursor, limit: $limit) { cursor items { ${DEV_FIELDS} } } }`,
  links:
    'query RogoItemLinks($ids: [ID!], $cols: [String!]) { items(ids: $ids) { id column_values(ids: $cols) { id ... on BoardRelationValue { linked_item_ids } } } }',
  itemDetails: `query RogoItemDetails($ids:[ID!],$cols:[String!]) {items(ids:$ids,limit:100){id state board{id} parent_item{id} column_values(ids:$cols, capabilities: [CALCULATED]){id text ${ROLLED_UP}}}}`,
  columnLabels:
    'query RogoColumnLabels($board: [ID!], $cols: [String]) { boards(ids: $board) { columns(ids: $cols, capabilities: [null, CALCULATED]) { id settings } } }',
  recent: `query RogoRecent($board:[ID!],$limit:Int!){boards(ids:$board){items_page(limit:$limit,query_params:{order_by:[{column_id:"__creation_log__",direction:desc}]}){cursor items{${RECENT_FIELDS}}}}}`,
  recentNext: `query RogoRecentNext($cursor:String!,$limit:Int!){next_items_page(cursor:$cursor,limit:$limit){cursor items{${RECENT_FIELDS}}}}`,
  createItem:
    'mutation RogoCreateItem($board:ID!,$group:String!,$name:String!,$values:JSON!) { create_item(board_id:$board,group_id:$group,item_name:$name,column_values:$values,create_labels_if_missing: false){id} }',
  createSubitem:
    'mutation RogoCreateSubitem($parent:ID!,$name:String!,$values:JSON!) { create_subitem(parent_item_id:$parent,item_name:$name,column_values:$values,create_labels_if_missing: false){id} }',
  subitems:
    'query RogoSubitems($ids:[ID!]) { items(ids:$ids) { subitems {id created_at creator_id parent_item {id}} } }',
  setValues:
    'mutation RogoSetValues($board: ID!, $item: ID!, $values: JSON!) { change_multiple_column_values(board_id: $board, item_id: $item, column_values: $values, create_labels_if_missing: false) { id } }',
  comment:
    'mutation RogoComment($item: ID!, $body: String!, $mentions: [UpdateMention!]) { create_update(item_id: $item, body: $body, mentions_list: $mentions) { id created_at } }',
} as const;

export interface MondayTicketBoardsOptions {
  readonly secrets: SecretBox | null;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly refused?: (fields: { connectionId: string; category: 'no_token' }) => void;
}

interface Call {
  readonly query: string;
  readonly boardId?: string;
  readonly variables?: Record<string, unknown>;
  readonly operationId?: string;
}

function targetOf(
  source: string | BoardAccess,
  call: Call,
  retry: number,
): TicketBoardFailureDetails & { operation: string } {
  const operation = call.query.split(/[ (]/)[1] ?? 'unknown';
  const { ids, item, parent, values, cols } = call.variables ?? {};
  const rows = z.array(z.string()).safeParse(ids).data;
  const itemIds = call.query === QUERIES.asset || call.query === QUERIES.boards ? undefined : rows;
  const itemId = item ?? parent ?? (itemIds?.length === 1 ? itemIds[0] : undefined);
  const columnIds =
    typeof values === 'string'
      ? Object.keys(JSON.parse(values) as object)
      : z.array(z.string()).safeParse(cols).data;
  return {
    operation,
    retry,
    ...(typeof source !== 'string' && { connectionId: source.id }),
    ...(call.operationId && { operationId: call.operationId }),
    ...(call.boardId && { boardId: call.boardId }),
    ...(typeof itemId === 'string' && { itemId }),
    ...(itemIds && { itemIds }),
    ...(columnIds && { columnIds }),
  };
}

const textOf = (values: readonly ColumnValue[], columnId: string | null): string | null => {
  if (columnId === null) return null;
  const text = values.find((value) => value.id === columnId)?.text;
  return text === undefined || text === null || text === '' ? null : text;
};

function soleKeyOf(value: ColumnValue): string | null {
  const filled = (value.battery_value ?? []).filter((entry) => entry.count > 0);
  return filled.length === 1 ? (filled[0]?.key ?? null) : null;
}

function labelsByKey(settings: unknown): Map<string, string> {
  const modern = z
    .object({ labels: z.array(z.object({ id, label: z.string() })) })
    .safeParse(settings);
  if (modern.success)
    return new Map(modern.data.labels.map((entry) => [entry.id, entry.label] as const));
  const indexed = z.object({ labels: z.record(z.string(), z.string()) }).safeParse(settings);
  return new Map(indexed.success ? Object.entries(indexed.data.labels) : []);
}

function labelsOf(type: string, parsed: unknown): string[] {
  const labels = z.object({ labels: z.unknown() }).safeParse(parsed);
  if (!labels.success) return [];
  const modern = z
    .array(z.object({ label: z.string(), is_deactivated: z.boolean().optional() }))
    .safeParse(labels.data.labels);
  if (modern.success)
    return modern.data
      .filter((label) => !label.is_deactivated && label.label !== '')
      .map((label) => label.label);
  if (type === 'dropdown') {
    const named = z.array(z.object({ name: z.string() })).safeParse(labels.data.labels);
    return named.success ? named.data.map((label) => label.name) : [];
  }
  const indexed = z.record(z.string(), z.string()).safeParse(labels.data.labels);
  return indexed.success ? Object.values(indexed.data).filter((label) => label !== '') : [];
}

function devItemOf(item: z.infer<typeof devItem>, columns: TicketBoardColumns): DevItem {
  const values = item.column_values;
  const status = textOf(values, columns.devStatus);
  return {
    id: item.id,
    name: item.name,
    parentId: item.parent_item?.id ?? null,
    parentChecked: values.find((v) => v.id === columns.devParent)?.checked === true,
    moduleItemIds: values.find((v) => v.id === columns.devModules)?.linked_item_ids ?? [],
    status,
    description: textOf(values, columns.devDescription) ?? '',
    type: textOf(values, columns.devType),
    ticketIds: values.find((value) => value.id === columns.devTickets)?.linked_item_ids ?? [],
  };
}
const devColumnsOf = (columns: TicketBoardColumns) => [
  columns.devParent,
  columns.devDescription,
  columns.devModules,
  columns.devTickets,
  columns.devType,
  columns.devStatus,
];
function ticketOf(item: z.infer<typeof ticketSchema>['items'][number], conn: BoardAccess): Ticket {
  const reporter = item.column_values.find((v) => v.column?.title === 'Reporter By');
  const filled = item.column_values.filter(
    (value) =>
      value.id !== conn.columns.ticketStatus &&
      value.type !== 'file' &&
      value.type !== 'board_relation' &&
      value.type !== 'mirror' &&
      value.text !== null &&
      value.text !== undefined &&
      value.text.trim() !== '',
  );
  return {
    id: item.id,
    name: item.name,
    parent: item.parent_item ? { id: item.parent_item.id, name: item.parent_item.name } : null,
    ...ticketHierarchy(item, conn.columns),
    description: textOf(item.column_values, conn.columns.ticketDetail) ?? '',
    severity: textOf(item.column_values, conn.columns.ticketSeverity),
    productItemIds:
      item.column_values.find((v) => v.id === conn.columns.ticketProduct)?.linked_item_ids ?? [],
    reporterId: reporter?.persons_and_teams?.find((v) => v.kind === 'person')?.id ?? null,
    status: textOf(item.column_values, conn.columns.ticketStatus),
    type: conn.columns.ticketType ? textOf(item.column_values, conn.columns.ticketType) : null,
    moduleItemIds:
      item.column_values.find((v) => v.id === conn.columns.ticketModules)?.linked_item_ids ?? [],
    devItemIds:
      item.column_values.find((v) => v.id === conn.columns.ticketDevelopment)?.linked_item_ids ??
      [],
    creatorId: item.creator_id ?? null,
    reporter: filled
      .filter(
        (value) =>
          value.id !== conn.columns.ticketDetail &&
          value.id !== conn.columns.ticketParent &&
          value.id !== conn.columns.ticketSeverity,
      )
      .map((value) => ({ title: value.column?.title ?? value.id, text: value.text ?? '' })),
    attachments: (item.assets ?? []).map((asset) => ({
      id: asset.id,
      name: asset.name,
      extension: (asset.file_extension ?? '').replace(/^\./, '').toLowerCase(),
      size: asset.file_size ?? null,
    })),
    createdAt: item.created_at,
  };
}

function updateOf(update: z.infer<typeof updateRow>): TicketUpdate {
  const text = update.text_body ?? '';
  return {
    id: update.id,
    authorId: update.creator_id ?? null,
    createdAt: update.created_at,
    marker: markerOf(text),
    text,
  };
}

export class MondayTicketBoards implements TicketBoards {
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: MondayTicketBoardsOptions) {
    this.fetch = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.sleep =
      options.sleep ??
      ((ms) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }));
  }

  async discover(token: string, boardIds: readonly string[]): Promise<DiscoveredBoard[]> {
    const load = async (ids: readonly string[]) => {
      const data = await this.call(token, boardsSchema, {
        query: QUERIES.boards,
        variables: { ids },
      });
      const users = data.users
        .filter((user) => user.enabled !== false)
        .map(({ id, name }) => ({ id, name }));
      return data.boards.map((board) => ({
        id: board.id,
        name: board.name,
        groups: board.groups.map(({ id, title }) => ({ id, name: title })),
        users,
        columns: board.columns.map((column) => ({
          id: column.id,
          title: column.title,
          type: column.type,
          labels: labelsOf(column.type, column.settings),
          targetBoardIds: z.array(id).safeParse(column.settings?.['boardIds']).data ?? [],
          partnerColumnId:
            z.string().safeParse(column.settings?.['reflectionColumnId']).data ?? null,
        })),
      }));
    };
    const boards = await load(boardIds);
    const targets = [
      ...new Set(
        boards.flatMap((board) =>
          board.columns
            .filter((c) => ['Product', 'Modules'].includes(c.title) && c.type === 'board_relation')
            .flatMap((c) => c.targetBoardIds),
        ),
      ),
    ].filter((target) => !boardIds.includes(target));
    if (targets.length > 0) boards.push(...(await load(targets)));
    const results: DiscoveredBoard[] = [];
    const sample = (board: (typeof boards)[number], values: ColumnValue[], itemId: string) => {
      if (board.id !== boardIds[1]) return;
      for (const column of board.columns) {
        const ticketId = values.find((v) => v.id === column.id)?.linked_item_ids?.[0];
        if (
          ticketId &&
          boardIds[0] &&
          column.targetBoardIds.length === 1 &&
          column.targetBoardIds.includes(boardIds[0])
        )
          pairs.set(column.id, { ticketId, itemId });
      }
    };
    const pairs = new Map<string, { ticketId: string; itemId: string }>();

    for (const board of boards) {
      const items: DiscoveredBoard['items'][number][] = [];
      if (board.id !== boardIds[0]) {
        const byTitle = (title: string) => board.columns.find((c) => c.title === title)?.id ?? null;
        const cols = board.columns
          .filter(
            (c) => c.type === 'board_relation' || c.title === 'Description' || c.title === 'Status',
          )
          .map((c) => c.id);
        let cursor: string | null = null;
        do {
          const page: Page<z.infer<typeof devItem>> = await this.page(token, devItem, cursor, {
            first: QUERIES.devItems,
            next: QUERIES.devItemsNext,
            boardId: board.id,
            cols,
          });
          for (const item of page.items) sample(board, item.column_values, item.id);
          const topLevel = page.items.filter((candidate) => !candidate.parent_item);
          for (const item of await this.labelled(token, board.id, topLevel)) {
            const values = item.column_values;
            items.push({
              id: item.id,
              name: item.name,
              description: textOf(values, byTitle('Description')) ?? '',
              moduleItemIds: values.find((v) => v.id === byTitle('Modules'))?.linked_item_ids ?? [],
              status: textOf(values, byTitle('Status')),
            });
          }
          cursor = page.cursor;
        } while (cursor !== null);
      }
      results.push({ ...board, items });
    }
    await this.matchPairs(token, boardIds, boards, pairs);
    return results;
  }

  private async matchPairs(
    token: string,
    boardIds: readonly string[],
    boards: {
      id: string;
      columns: { id: string; targetBoardIds: string[]; partnerColumnId: string | null }[];
    }[],
    pairs: Map<string, { ticketId: string; itemId: string }>,
  ) {
    const tickets = boards.find((b) => b.id === boardIds[0]);
    const development = boards.find((b) => b.id === boardIds[1]);
    if (tickets && development && pairs.size > 0) {
      const cols = tickets.columns.filter((c) => c.targetBoardIds.includes(development.id));
      const linked = await this.call(token, linksSchema, {
        query: QUERIES.links,
        variables: {
          ids: [...pairs.values()].map((pair) => pair.ticketId),
          cols: cols.map((c) => c.id),
        },
      });
      for (const [columnId, pair] of pairs) {
        const ticket = linked.items.find((item) => item.id === pair.ticketId);
        const candidates = cols.filter((c) =>
          ticket?.column_values.some(
            (v) => v.id === c.id && v.linked_item_ids?.includes(pair.itemId),
          ),
        );
        const [match] = candidates;
        const source = development.columns.find((c) => c.id === columnId);
        if (
          match &&
          candidates.length === 1 &&
          source &&
          [...pairs.values()].filter(
            (v) => v.itemId === pair.itemId && v.ticketId === pair.ticketId,
          ).length === 1
        ) {
          source.partnerColumnId ??= match.id;
          match.partnerColumnId ??= source.id;
        }
      }
    }
  }

  async me(conn: BoardAccess): Promise<{ id: string }> {
    const data = await this.call(conn, meSchema, { query: QUERIES.me });
    return { id: data.me.id };
  }

  async candidates(conn: BoardAccess, since: Date): Promise<TicketCandidates> {
    const { ticketStatus, ticketParent } = conn.columns;
    const cols = ticketParent ? [ticketStatus, ticketParent] : [ticketStatus];
    const found = [];
    let pages = 0;
    let cursor: string | null = null;
    for (let page = 0; page < CANDIDATE_PAGES; page += 1) {
      const items: Page<z.infer<typeof candidateItem>> = await this.page(
        conn,
        candidateItem,
        cursor,
        {
          first: QUERIES.candidates,
          next: QUERIES.candidatesNext,
          boardId: conn.ticketsBoardId,
          cols,
        },
      );
      pages += 1;
      for (const item of items.items) {
        found.push({
          id: item.id,
          createdAt: item.created_at,
          updatedAt: item.updated_at ?? item.created_at,
          status: textOf(item.column_values, conn.columns.ticketStatus),
          ...ticketHierarchy(item, conn.columns),
        });
      }
      const older = items.items.some((item) => item.created_at.getTime() <= since.getTime());
      cursor = older ? null : items.cursor;
      if (cursor === null) break;
    }
    return ticketCandidates(found, since, pages, cursor !== null);
  }

  async ticket(conn: BoardAccess, ticketId: string): Promise<Ticket | null> {
    return ticketFrom(await this.ticketsRead(conn, [ticketId]), ticketId);
  }

  async ticketsRead(conn: BoardAccess, ids: readonly string[]): Promise<TicketsRead> {
    const tickets = new Map<string, Ticket>();
    const elsewhere = new Set<string>();
    for (let i = 0; i < ids.length; i += PAGE) {
      const data = await this.call(conn, ticketSchema, {
        boardId: conn.ticketsBoardId,
        query: QUERIES.ticket,
        variables: { ids: ids.slice(i, i + PAGE) },
      });
      for (const item of data.items)
        if (item.board.id === conn.ticketsBoardId) tickets.set(item.id, ticketOf(item, conn));
        else elsewhere.add(item.id);
    }
    return { tickets, elsewhere };
  }

  async attachment(
    conn: BoardAccess,
    ticketId: string,
    attachmentId: string,
  ): Promise<TicketAttachmentContent | null> {
    const ticket = await this.ticket(conn, ticketId);
    const listed = ticket?.attachments.find((one) => one.id === attachmentId);
    if (listed === undefined) return null;
    if (listed.size !== null && listed.size > TICKET_ATTACHMENT_MAX_BYTES)
      throw new TicketBoardError('rejected_value', 'The attachment is too large to read.');
    const data = await this.call(conn, assetSchema, {
      query: QUERIES.asset,
      variables: { ids: [attachmentId] },
    });
    const url = data.assets.find((asset) => asset.id === attachmentId)?.public_url;
    if (url === undefined || url === null) return null;
    return { name: listed.name, extension: listed.extension, content: await this.download(url) };
  }

  private async download(url: string): Promise<Buffer> {
    const controller = new AbortController();
    const response = await withTimeout(
      this.fetch(url, { signal: controller.signal }),
      this.timeoutMs * 4,
      {
        onTimeout: () => {
          controller.abort();
        },
        makeError: () =>
          new TicketBoardError('timeout', 'The attachment did not download in time.'),
      },
    ).catch((error: unknown) => {
      if (error instanceof TicketBoardError) throw error;
      throw new TicketBoardError('unavailable', 'The attachment could not be downloaded.');
    });
    if (!response.ok)
      throw new TicketBoardError(
        'unavailable',
        `The attachment download answered ${String(response.status)}.`,
      );
    const content = Buffer.from(await response.arrayBuffer());
    if (content.length > TICKET_ATTACHMENT_MAX_BYTES)
      throw new TicketBoardError('rejected_value', 'The attachment is too large to read.');
    return content;
  }

  async ticketsUnder(conn: BoardAccess, parentId: string, limit: number): Promise<Ticket[]> {
    const parent = await this.call(conn, ticketSchema, {
      boardId: conn.ticketsBoardId,
      query: QUERIES.ticket,
      variables: { ids: [parentId] },
    });
    const ids = (parent.items[0]?.subitems ?? []).map((child) => child.id).slice(0, limit);
    if (ids.length === 0) return [];
    const { tickets } = await this.ticketsRead(conn, ids);
    return [...tickets.values()];
  }

  async updatesSince(conn: BoardAccess, itemId: string, at: Date): Promise<TicketUpdate[]> {
    const found = await this.updatesSinceEach(conn, [{ itemId, at }]);
    return found.get(itemId) ?? [];
  }

  async updatesSinceEach(
    conn: BoardAccess,
    asks: readonly UpdatesAsk[],
  ): Promise<Map<string, TicketUpdate[]>> {
    const found = new Map(asks.map((ask) => [ask.itemId, [] as TicketUpdate[]]));
    for (let i = 0; i < asks.length; i += UPDATE_ITEMS) {
      let pending = asks.slice(i, i + UPDATE_ITEMS);
      let page = 1;
      while (pending.length > 0) {
        const data = await this.call(conn, updatesSchema, {
          query: QUERIES.updates,
          variables: { ids: pending.map((ask) => ask.itemId), limit: UPDATES, page },
        });
        const batches = new Map(data.items.map((item) => [item.id, item.updates ?? []]));
        pending = pending.filter(({ itemId, at }) => {
          const batch = batches.get(itemId) ?? [];
          const newer = batch.filter((update) => update.created_at > at);
          found.get(itemId)?.push(...newer.map((update) => updateOf(update)));
          return batch.length === UPDATES && newer.length === batch.length;
        });
        page += 1;
      }
    }
    for (const updates of found.values())
      updates.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return found;
  }

  async openDevItems(conn: BoardAccess): Promise<DevItem[]> {
    const cols = devColumnsOf(conn.columns);
    const found: DevItem[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < DEV_ITEM_PAGES; page += 1) {
      const items: Page<z.infer<typeof devItem>> = await this.page(conn, devItem, cursor, {
        first: QUERIES.devItems,
        next: QUERIES.devItemsNext,
        boardId: conn.developmentBoardId,
        cols,
      });
      const labelled = await this.labelled(conn, conn.developmentBoardId, items.items);
      found.push(
        ...labelled
          .map((item) => devItemOf(item, conn.columns))
          .filter((item) => item.status === null || !conn.closedLabels.includes(item.status)),
      );
      cursor = items.cursor;
      if (cursor === null) break;
    }
    if (cursor !== null)
      getLogger().warn(
        { connectionId: conn.id, category: 'truncated' },
        'product.tickets.truncated',
      );
    return found;
  }
  private draftValues(conn: BoardAccess, draft: SubitemDraft) {
    return JSON.stringify({
      ...(draft.productItemId && {
        [conn.columns.devProduct]: { item_ids: [Number(draft.productItemId)] },
      }),
      ...(draft.description && { [conn.columns.devDescription]: { text: draft.description } }),
      ...(draft.status && { [conn.columns.devStatus]: { label: draft.status } }),
      [conn.columns.devModules]: { item_ids: [Number(draft.moduleItemId)] },
      [conn.columns.devOwner]: { personsAndTeams: [{ id: Number(draft.ownerId), kind: 'person' }] },
      ...(draft.type !== null && { [conn.columns.devType]: { labels: [draft.type] } }),
    });
  }
  async createItem(conn: BoardAccess, draft: SubitemDraft, groupId: string, operationId: string) {
    const data = await this.call(conn, createdItemSchema, {
      boardId: conn.developmentBoardId,
      query: QUERIES.createItem,
      variables: {
        board: conn.developmentBoardId,
        group: groupId,
        name: draft.name,
        values: this.draftValues(conn, draft),
      },
      operationId,
    });
    return data.create_item;
  }
  async itemsCreatedSince(conn: BoardAccess, groupId: string, since: Date): Promise<Subitem[]> {
    const found: Subitem[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<z.infer<typeof recentItem>> = await this.page(conn, recentItem, cursor, {
        first: QUERIES.recent,
        next: QUERIES.recentNext,
        boardId: conn.developmentBoardId,
        cols: [],
      });
      for (const item of page.items)
        if (!item.parent_item && item.group?.id === groupId && item.created_at >= since)
          found.push({
            id: item.id,
            creatorId: item.creator_id ?? null,
            createdAt: item.created_at,
          });
      cursor = page.cursor;
      if (page.items.some((item) => item.created_at < since)) break;
    } while (cursor);
    return found;
  }
  private async labelled<T extends { column_values: ColumnValue[] }>(
    source: string | BoardAccess,
    boardId: string,
    items: readonly T[],
  ): Promise<readonly T[]> {
    const cols = [
      ...new Set(
        items.flatMap((item) =>
          item.column_values.filter((value) => soleKeyOf(value) !== null).map((value) => value.id),
        ),
      ),
    ];
    if (cols.length === 0) return items;
    const data = await this.call(source, columnLabelsSchema, {
      boardId,
      query: QUERIES.columnLabels,
      variables: { board: [boardId], cols },
    });
    const labels = new Map(
      (data.boards[0]?.columns ?? []).map((column) => [column.id, labelsByKey(column.settings)]),
    );
    return items.map((item) => ({
      ...item,
      column_values: item.column_values.map((value) => {
        const key = soleKeyOf(value);
        return key === null ? value : { ...value, text: labels.get(value.id)?.get(key) ?? null };
      }),
    }));
  }

  private async itemDetails(conn: BoardAccess, ids: readonly string[]) {
    const data = await this.call(conn, itemDetailsSchema, {
      boardId: conn.developmentBoardId,
      query: QUERIES.itemDetails,
      variables: { ids, cols: [conn.columns.devStatus] },
    });
    return data.items.filter((item) => item.board.id === conn.developmentBoardId);
  }
  async developmentItemState(conn: BoardAccess, id: string) {
    const items = await this.itemDetails(conn, [id]);
    return items.find((item) => item.id === id)?.state ?? 'unavailable';
  }
  async itemStatuses(conn: BoardAccess, ids: readonly string[]) {
    const statuses = new Map<string, string | null>();
    for (let i = 0; i < ids.length; i += PAGE) {
      const items = await this.itemDetails(conn, ids.slice(i, i + PAGE));
      for (const item of await this.labelled(conn, conn.developmentBoardId, items))
        if (item.state === 'active')
          statuses.set(item.id, textOf(item.column_values, conn.columns.devStatus));
    }
    return statuses;
  }
  async createSubitem(
    conn: BoardAccess,
    parentItemId: string,
    draft: SubitemDraft,
    operationId: string,
  ): Promise<{ id: string }> {
    const [parent] = await this.itemDetails(conn, [parentItemId]);
    if (parent?.id !== parentItemId || parent.state !== 'active' || parent.parent_item)
      throw new TicketBoardError('rejected_value', 'Choose a top-level Development item.');
    const data = await this.call(conn, createdSubitemSchema, {
      boardId: conn.developmentBoardId,
      query: QUERIES.createSubitem,
      variables: { parent: parentItemId, name: draft.name, values: this.draftValues(conn, draft) },
      operationId,
    });
    return data.create_subitem;
  }
  async subitemsOf(conn: BoardAccess, parentItemId: string, since: Date): Promise<Subitem[]> {
    const data = await this.call(conn, subitemsSchema, {
      boardId: conn.developmentBoardId,
      query: QUERIES.subitems,
      variables: { ids: [parentItemId] },
    });
    return (data.items[0]?.subitems ?? [])
      .filter((item) => item.parent_item?.id === parentItemId && item.created_at >= since)
      .map((item) => ({
        id: item.id,
        creatorId: item.creator_id ?? null,
        createdAt: item.created_at,
      }));
  }
  async setTicketText(
    conn: BoardAccess,
    ticketId: string,
    text: { name: string; detail: string },
    operationId: string,
  ) {
    await this.writeValues(
      conn,
      conn.ticketsBoardId,
      ticketId,
      { name: text.name, [conn.columns.ticketDetail]: { text: text.detail } },
      operationId,
    );
  }
  async setTicketLinks(
    conn: BoardAccess,
    ticketId: string,
    delta: LinkDelta,
    operationId: string,
  ): Promise<void> {
    const ticket = await this.ticket(conn, ticketId);
    if (!ticket) throw new TicketBoardError('not_found', 'No ticket.');
    const ids = changedLinks(ticket.devItemIds, delta);
    if (ids)
      await this.writeValues(
        conn,
        conn.ticketsBoardId,
        ticketId,
        { [conn.columns.ticketDevelopment]: { item_ids: ids.map(Number) } },
        operationId,
      );
  }
  private async writeValues(
    conn: BoardAccess,
    board: string,
    item: string,
    values: Record<string, unknown>,
    operationId: string,
  ) {
    if (Object.keys(values).length === 0) return;
    await this.call(conn, changedSchema, {
      boardId: board,
      query: QUERIES.setValues,
      variables: { board, item, values: JSON.stringify(values) },
      operationId,
    });
  }
  private mappedColumns(columns: TicketBoardColumns, values: ItemValues) {
    if (values.on === 'devItem')
      return values.status ? { [columns.devStatus]: { label: values.status } } : {};
    const modules = values.moduleItemIds ?? (values.moduleItemId ? [values.moduleItemId] : []);
    return {
      ...(values.status && { [columns.ticketStatus]: { label: values.status } }),
      ...(values.productItemIds?.length && {
        [columns.ticketProduct]: { item_ids: values.productItemIds.map(Number) },
      }),
      ...(values.severity && { [columns.ticketSeverity]: { labels: [values.severity] } }),
      ...(columns.ticketType && values.type && { [columns.ticketType]: { labels: [values.type] } }),
      ...(modules.length > 0 && { [columns.ticketModules]: { item_ids: modules.map(Number) } }),
    };
  }

  async setColumns(
    conn: BoardAccess,
    itemId: string,
    values: ItemValues,
    operationId: string,
  ): Promise<void> {
    const { columns } = conn;

    return this.writeValues(
      conn,
      values.on === 'ticket' ? conn.ticketsBoardId : conn.developmentBoardId,
      itemId,
      this.mappedColumns(columns, values),
      operationId,
    );
  }
  async comment(
    conn: BoardAccess,
    itemId: string,
    body: string,
    mentionUserIds: readonly string[],
    operationId: string,
  ): Promise<PostedComment> {
    const data = await this.call(conn, commentSchema, {
      query: QUERIES.comment,
      variables: {
        item: itemId,
        body: withMarker(body, operationId),
        mentions:
          mentionUserIds.length === 0
            ? null
            : mentionUserIds.map((userId) => ({ id: userId, type: 'User' })),
      },
      operationId,
    });
    return { id: data.create_update.id, createdAt: data.create_update.created_at };
  }

  private tokenOf(conn: BoardAccess): string {
    if (this.options.secrets === null || conn.tokenSealed === null) {
      this.options.refused?.({ connectionId: conn.id, category: 'no_token' });
      throw new TicketBoardError(
        'no_token',
        this.options.secrets === null
          ? 'CONNECTOR_SECRET_KEY is not set: no board token can be read.'
          : 'The connection has no token: connect the board again with one.',
      );
    }
    try {
      return this.options.secrets.open(conn.tokenSealed);
    } catch {
      this.options.refused?.({ connectionId: conn.id, category: 'no_token' });
      throw new TicketBoardError(
        'no_token',
        'The connection’s token cannot be read with this key: connect the board again.',
      );
    }
  }

  private async call<T extends z.ZodType>(
    source: string | BoardAccess,
    schema: T,
    call: Call,
    retry = 0,
  ): Promise<z.infer<T>> {
    const target = targetOf(source, call, retry);
    const start = Date.now();
    const fields = { stage: 'monday', callId: randomUUID(), ...target };
    historyEvent({ ...fields, result: 'started' });
    let delay: number;
    try {
      const token = typeof source === 'string' ? source : this.tokenOf(source);
      const reply = await this.post(token, call, target);
      const durationMs = Date.now() - start;
      if (reply.retrySeconds === undefined) {
        const parsed = schema.safeParse(reply.data);
        if (!parsed.success)
          throw new TicketBoardError(
            'invalid_reply',
            'Monday answered in a shape Rogo does not read.',
            reply.details,
          );
        historyEvent({ ...fields, ...reply.details, result: 'ok', durationMs });
        return parsed.data;
      }
      delay = Math.min(reply.retrySeconds, RETRY_MAX_SECONDS) * 1000;
      historyEvent({
        ...fields,
        ...reply.details,
        result: 'pending',
        cause: 'rate_limited',
        action: 'retry',
        durationMs,
        waitMs: delay,
      });
    } catch (error) {
      const failure =
        error instanceof TicketBoardError
          ? error
          : new TicketBoardError('unavailable', 'Monday could not be reached.');
      const details = { ...target, ...failure.details };
      historyEvent({
        ...fields,
        ...details,
        result: 'failed',
        cause: failure.category,
        durationMs: Date.now() - start,
      });
      throw new TicketBoardError(failure.category, failure.message, details);
    }
    await this.sleep(delay);
    return this.call(source, schema, call, retry + 1);
  }

  private async page<T extends z.ZodType>(
    token: string | BoardAccess,
    item: T,
    cursor: string | null,
    read: { first: string; next: string; boardId: string; cols: readonly string[] },
  ): Promise<Page<z.infer<T>>> {
    if (cursor === null) {
      const data = await this.call(token, firstPageOf(item), {
        boardId: read.boardId,
        query: read.first,
        variables: { board: [read.boardId], limit: PAGE, cols: read.cols },
      });
      const first = data.boards[0]?.items_page;
      return { cursor: first?.cursor ?? null, items: first?.items ?? [] };
    }
    const data = await this.call(token, nextPageOf(item), {
      boardId: read.boardId,
      query: read.next,
      variables: { cursor, limit: PAGE, cols: read.cols },
    });
    return { cursor: data.next_items_page.cursor ?? null, items: data.next_items_page.items };
  }

  private async post(token: string, call: Call, target: TicketBoardFailureDetails) {
    const controller = new AbortController();
    return withTimeout(
      this.fetch(MONDAY_API_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: token,
          'api-version': MONDAY_API_VERSION,
          ...(call.operationId !== undefined && { 'idempotency-key': call.operationId }),
        },
        body: JSON.stringify({ query: call.query, variables: call.variables ?? {} }),
        signal: controller.signal,
      }).then((response) => readMondayReply(response, target)),
      this.timeoutMs,
      {
        onTimeout: () => {
          controller.abort();
        },
        makeError: () => new TicketBoardError('timeout', 'Monday did not answer in time.'),
      },
    );
  }
}
