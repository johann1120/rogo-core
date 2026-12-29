export interface SimColumn {
  id: string;
  title: string;
  type: string;
  labels: string[];
  calculated?: boolean;
}
export interface SimItem {
  state?: 'active' | 'deleted' | 'archived';
  parentId?: string;
  groupId?: string;
  childCount?: number;
  id: string;
  boardId: string;
  name: string;
  createdAt: string;
  updatedAt?: string;
  creatorId: string | null;
  values: Record<string, unknown>;
  assets: SimAsset[];
}
export interface SimAsset {
  id: string;
  name: string;
  extension: string;
  content: Buffer;
}
interface SimUpdate {
  id: string;
  itemId: string;
  text: string;
  createdAt: string;
  creatorId: string | null;
}
export interface SimRequest {
  operation: string;
  query: string;
  variables: Record<string, unknown>;
  headers: Record<string, string>;
  aborted: () => boolean;
}

const SIM_FILES = 'https://files.sim/';

export const SIM = {
  token: 'monday-token-for-the-simulator',
  meId: '900',
  ticketsBoard: '111',
  developmentBoard: '222',
  columns: {
    ticketParent: 'parent',
    ticketDetail: 'long_text_details',
    ticketProduct: 'ticket_product',
    ticketSeverity: 'severity',
    devParent: 'dev_parent',
    devProduct: 'dev_product',
    devDescription: 'dev_description',
    ticketStatus: 'status_triage',
    ticketModules: 'ticket_modules',
    ticketType: 'ticket_type',
    ticketDevelopment: 'development',
    devModules: 'dev_modules',
    devTickets: 'board_relation_tickets',
    devOwner: 'people_owner',
    devType: 'status_type',
    devStatus: 'status_dev',
  },
} as const;

function targetsOf(column: string) {
  if (column === SIM.columns.devTickets) return [SIM.ticketsBoard];
  if (column === SIM.columns.ticketDevelopment) return [SIM.developmentBoard];
  return [];
}
const jsonOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'string' ? (JSON.parse(value) as Record<string, unknown>) : {};

function cursorOf(boardId: string, next: number, newestFirst: boolean): string {
  return `${boardId}:${String(next)}:${newestFirst ? 'n' : 'i'}`;
}

export class MondaySimulator {
  readonly boards = new Map<string, { name: string; columns: SimColumn[] }>();
  readonly items = new Map<string, SimItem>();
  readonly updates: SimUpdate[] = [];
  readonly requests: SimRequest[] = [];
  pageSize = 100;
  now: () => Date = () => new Date();
  private readonly stored = new Map<string, { reply: unknown; at: number }>();
  private readonly queued: (() => Response | Promise<Response>)[] = [];
  private lost = 0;
  private sequence = 5000;

  constructor() {
    this.boards.set(SIM.ticketsBoard, {
      name: 'Tickets',
      columns: [
        { id: SIM.columns.ticketParent, title: 'Parent', type: 'checkbox', labels: [] },
        {
          id: SIM.columns.ticketSeverity,
          title: 'Severity',
          type: 'dropdown',
          labels: ['Minor', 'Major', 'Critical'],
        },
        { id: SIM.columns.ticketProduct, title: 'Product', type: 'board_relation', labels: [] },
        { id: 'long_text_details', title: 'Details', type: 'long_text', labels: [] },
        { id: 'text_email', title: 'Reporter email', type: 'text', labels: [] },
        {
          id: SIM.columns.ticketDevelopment,
          title: 'Development',
          type: 'board_relation',
          labels: [],
        },
        { id: SIM.columns.ticketType, title: 'Type', type: 'dropdown', labels: ['Bug', 'Feature'] },
        { id: SIM.columns.ticketModules, title: 'Modules', type: 'board_relation', labels: [] },
        { id: 'files', title: 'Files', type: 'file', labels: [] },
        {
          id: SIM.columns.ticketStatus,
          title: 'Status',
          type: 'status',
          labels: ['Triaged', 'Duplicate', 'Not Started', 'Done'],
        },
      ],
    });
    this.boards.set(SIM.developmentBoard, {
      name: 'Development',
      columns: [
        { id: SIM.columns.devDescription, title: 'Description', type: 'long_text', labels: [] },
        { id: SIM.columns.devProduct, title: 'Product', type: 'board_relation', labels: [] },
        { id: SIM.columns.devParent, title: 'Parent', type: 'checkbox', labels: [] },
        { id: SIM.columns.devModules, title: 'Modules', type: 'board_relation', labels: [] },
        { id: SIM.columns.devTickets, title: 'Tickets', type: 'board_relation', labels: [] },
        {
          id: SIM.columns.devOwner,
          title: 'Owner',
          type: 'people',
          labels: [],
          calculated: true,
        },
        {
          id: SIM.columns.devType,
          title: 'Type',
          type: 'dropdown',
          labels: ['Bug', 'Feature'],
          calculated: true,
        },
        {
          id: SIM.columns.devStatus,
          title: 'Status',
          type: 'status',
          labels: ['In progress', 'Done', 'Canceled', 'Deferred', 'Queued', 'Building'],
        },
      ],
    });
  }

  rollUpDevStatus(): this {
    const column = this.columnOf(SIM.developmentBoard, SIM.columns.devStatus);
    if (column) column.calculated = true;
    return this;
  }

  readonly fetch: typeof fetch = async (url, init) => {
    const file = this.file(url);
    if (file !== null) return file;
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => [
        key.toLowerCase(),
        value,
      ]),
    );
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      query: string;
      variables: Record<string, unknown>;
    };
    const operation = /^(?:query|mutation) (\w+)/.exec(body.query)?.[1] ?? '';
    const signal = init?.signal ?? undefined;
    this.requests.push({
      operation,
      query: body.query,
      variables: body.variables,
      headers,
      aborted: () => signal?.aborted === true,
    });
    if (
      /(create_column|move_\w+|delete_\w+|archive_\w+)\s*\(/.test(body.query) ||
      body.query.includes('create_labels_if_missing: true')
    )
      throw new Error('Forbidden Monday mutation');
    const queued = this.queued.shift();
    if (queued !== undefined) return queued();
    if (headers['authorization'] !== SIM.token) return new Response('{}', { status: 401 });
    const key = headers['idempotency-key'];
    const replay = key === undefined ? undefined : this.stored.get(key);
    if (replay && this.now().getTime() - replay.at < 30 * 60_000)
      return Response.json(replay.reply, { headers: { 'Idempotency-Replayed': 'true' } });
    const rejection = operation === 'RogoSetValues' ? this.statusRejection(body.variables) : null;
    if (rejection) return rejection;
    const reply = { data: this.run(operation, body.variables, body.query) };
    if (key !== undefined) this.stored.set(key, { reply, at: this.now().getTime() });
    if (body.query.startsWith('mutation') && this.lost > 0) {
      this.lost -= 1;
      throw new Error('socket hang up');
    }
    return Response.json(reply);
  };

  private statusRejection(variables: Record<string, unknown>) {
    const item = this.items.get(String(variables['item']));
    const columns = this.boards.get(String(variables['board']))?.columns ?? [];
    const values = jsonOf(variables['values']);
    for (const [id, value] of Object.entries(values)) {
      const column = columns.find((entry) => entry.id === id);
      if (!item || column?.type !== 'status') continue;
      if (item.state === 'deleted')
        return Response.json({
          errors: [{ extensions: { code: 'ColumnValueException', error_data: { column_id: id } } }],
        });
      const label =
        typeof value === 'object' && value !== null && 'label' in value ? value.label : null;
      if (typeof label !== 'string' || !column.labels.includes(label))
        return Response.json({
          extensions: { request_id: 'sim-status' },
          errors: [
            {
              message: 'Rejected customer label ' + String(label),
              extensions: {
                code: 'InvalidStatusLabelException',
                error_data: { column_id: id, column_value: value },
              },
            },
          ],
        });
    }
    return null;
  }

  replyNext(...replies: (Response | (() => Response | Promise<Response>))[]): void {
    this.queued.push(
      ...replies.map((reply) => (typeof reply === 'function' ? reply : () => reply)),
    );
  }

  loseNextResponse(): void {
    this.lost += 1;
  }

  expireIdempotency(): void {
    this.stored.clear();
  }

  private file(url: string | URL | Request): Response | null {
    const address = url instanceof Request ? url.url : String(url);
    if (!address.startsWith(SIM_FILES)) return null;
    const asset = this.assetOf(address.slice(SIM_FILES.length));
    return asset === undefined
      ? new Response('missing', { status: 404 })
      : new Response(new Uint8Array(asset.content));
  }

  private assetOf(id: string): SimAsset | undefined {
    for (const item of this.items.values()) {
      const found = item.assets.find((asset) => asset.id === id);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  addItem(item: Partial<SimItem> & { id: string; boardId: string }): SimItem {
    const added: SimItem = {
      name: `Item ${item.id}`,
      createdAt: this.now().toISOString(),
      creatorId: null,
      values: {},
      assets: [],
      ...item,
    };
    this.items.set(added.id, added);
    return added;
  }

  addUpdate(itemId: string, update: { creatorId: string | null; text: string; at: Date }): void {
    this.updates.push({
      id: this.nextId(),
      itemId,
      text: update.text,
      createdAt: update.at.toISOString(),
      creatorId: update.creatorId,
    });
  }

  textOf(itemId: string, columnId: string): string | null {
    const item = this.items.get(itemId);
    const column = this.columnOf(item?.boardId ?? '', columnId);
    if (item === undefined || column === undefined) return null;
    const text = this.render(item, column)['text'];
    return typeof text !== 'string' || text === '' ? null : text;
  }

  linkedOf(itemId: string, columnId: string): string[] {
    const stored = new Map(Object.entries(this.items.get(itemId)?.values ?? {})).get(columnId) as
      | { item_ids?: number[] }
      | undefined;
    return (stored?.item_ids ?? []).map(String);
  }

  private nextId(): string {
    this.sequence += 1;
    return String(this.sequence);
  }

  private columnOf(boardId: string, columnId: string): SimColumn | undefined {
    return this.boards.get(boardId)?.columns.find((column) => column.id === columnId);
  }

  private rolledUp(item: SimItem, column: SimColumn): Map<string, number> {
    const children = [...this.items.values()].filter((child) => child.parentId === item.id);
    const counts = new Map<string, number>();
    if (children.length === 0) {
      const label = String(this.render(item, column)['text']);
      const index = column.labels.indexOf(label);
      if (index !== -1) counts.set(String(index + 1), 1);
      return counts;
    }
    for (const child of children)
      for (const [key, count] of this.rolledUp(child, column))
        counts.set(key, (counts.get(key) ?? 0) + count);
    return counts;
  }

  private shownValue(item: SimItem, column: SimColumn): Record<string, unknown> {
    const value = this.render(item, column);
    if (column.type !== 'status' || column.calculated !== true) return value;
    return {
      ...value,
      text: '',
      battery_value: [...this.rolledUp(item, column)].map(([key, count]) => ({ key, count })),
    };
  }

  private render(item: SimItem, column: SimColumn): Record<string, unknown> {
    const stored = item.values[column.id];
    const base = { id: column.id, type: column.type, column: { title: column.title } };
    switch (column.type) {
      case 'checkbox': {
        return { ...base, checked: stored === true, text: stored === true ? 'v' : '' };
      }
      case 'long_text': {
        return {
          ...base,
          text:
            typeof stored === 'string'
              ? stored
              : ((stored as { text: string } | undefined)?.text ?? ''),
        };
      }
      case 'status': {
        const label =
          typeof stored === 'string'
            ? stored
            : ((stored as { label?: string } | undefined)?.label ?? '');
        return { ...base, text: label, is_done: label === 'Done' };
      }
      case 'dropdown': {
        return {
          ...base,
          text: ((stored as { labels?: string[] } | undefined)?.labels ?? []).join(', '),
        };
      }
      case 'link': {
        const link = stored as { url?: string; text?: string } | undefined;
        return {
          ...base,
          text: link === undefined ? '' : `${link.text ?? ''} - ${link.url ?? ''}`,
          url: link?.url ?? null,
        };
      }
      case 'board_relation': {
        return { ...base, text: '', linked_item_ids: this.linkedOf(item.id, column.id) };
      }
      case 'people': {
        return { ...base, text: stored === undefined ? '' : 'Someone' };
      }
      case 'file': {
        return { ...base, text: item.assets.map((asset) => asset.name).join(', ') };
      }
      default: {
        return { ...base, text: typeof stored === 'string' ? stored : '' };
      }
    }
  }

  private shown(item: SimItem, cols: unknown, query: string): Record<string, unknown> {
    const rollups = /column_values\([^)]*capabilities: \[CALCULATED\]/.test(query);
    const columns = this.boards.get(item.boardId)?.columns ?? [];
    const wanted = Array.isArray(cols) ? (cols as string[]) : null;
    return {
      id: item.id,
      name: item.name,
      state: item.state ?? 'active',
      board: { id: item.boardId },
      group: { id: item.groupId ?? 'topics' },
      subitems:
        item.childCount === undefined
          ? [...this.items.values()]
              .filter((child) => child.parentId === item.id)
              .map(({ id }) => ({ id }))
          : Array.from({ length: item.childCount }, (_, i) => ({ id: String(i) })),
      parent_item: item.parentId
        ? { id: item.parentId, name: this.items.get(item.parentId)?.name ?? '' }
        : null,
      created_at: item.createdAt,
      updated_at: item.updatedAt ?? item.createdAt,
      creator_id: item.creatorId,
      column_values: columns
        .filter((column) => wanted === null || wanted.includes(column.id))
        .filter((column) => rollups || column.type !== 'status' || column.calculated !== true)
        .map((column) => this.shownValue(item, column)),
      assets: item.assets.map((asset) => ({
        id: asset.id,
        name: asset.name,
        file_extension: `.${asset.extension}`,
        file_size: asset.content.length,
      })),
    };
  }

  private page(
    boardId: string,
    offset: number,
    limit: number,
    cols: unknown,
    newestFirst: boolean,
    query: string,
  ) {
    const all = [...this.items.values()]
      .filter((item) => item.boardId === boardId)
      .toSorted((a, b) =>
        newestFirst ? b.createdAt.localeCompare(a.createdAt) : a.id.localeCompare(b.id),
      );
    const size = Math.min(limit, this.pageSize);
    const next = offset + size;
    return {
      cursor: next < all.length ? cursorOf(boardId, next, newestFirst) : null,
      items: all.slice(offset, next).map((item) => this.shown(item, cols, query)),
    };
  }

  private listed(variables: Record<string, unknown>, query: string): string[] {
    const limit = /items\(ids: ?\$ids, ?limit: ?(\d+)\)/.exec(query)?.[1] ?? '25';
    return (variables['ids'] as string[]).slice(0, Number(limit));
  }

  private run(operation: string, variables: Record<string, unknown>, query: string): unknown {
    switch (operation) {
      case 'RogoMe': {
        return { me: { id: SIM.meId } };
      }
      case 'RogoBoards': {
        const rollups = query.includes('columns(capabilities: [null, CALCULATED])');
        return {
          boards: (variables['ids'] as string[]).flatMap((id) => {
            const board = this.boards.get(id);
            return board === undefined
              ? []
              : [
                  {
                    id,
                    name: board.name,
                    groups: [{ id: 'new', title: 'New' }],
                    columns: board.columns
                      .filter((column) => rollups || column.calculated !== true)
                      .map((column) => ({
                        id: column.id,
                        title: column.title,
                        type: column.type,
                        settings: {
                          boardIds: targetsOf(column.id),
                          labels: column.labels.map((label, index) => ({ id: index + 1, label })),
                        },
                      })),
                  },
                ];
          }),
          users: [
            { id: SIM.meId, name: 'Owner', enabled: true },
            { id: '9999', name: 'Left the account', enabled: false },
          ],
        };
      }
      case 'RogoColumnLabels': {
        const [boardId] = variables['board'] as string[];
        const cols = variables['cols'] as string[];
        return {
          boards: [
            {
              columns: (this.boards.get(boardId ?? '')?.columns ?? [])
                .filter((column) => cols.includes(column.id))
                .map((column) => ({
                  id: column.id,
                  settings: {
                    labels: column.labels.map((label, index) => ({ id: index + 1, label })),
                  },
                })),
            },
          ],
        };
      }
      case 'RogoRecent':
      case 'RogoCandidates':
      case 'RogoDevItems': {
        const [boardId] = variables['board'] as string[];
        return {
          boards: [
            {
              items_page: this.page(
                boardId ?? '',
                0,
                Number(variables['limit']),
                variables['cols'],
                operation === 'RogoCandidates' || operation === 'RogoRecent',
                query,
              ),
            },
          ],
        };
      }
      case 'RogoRecentNext':
      case 'RogoCandidatesNext':
      case 'RogoDevItemsNext': {
        const [boardId, offset, order] = String(variables['cursor']).split(':');
        return {
          next_items_page: this.page(
            boardId ?? '',
            Number(offset),
            Number(variables['limit']),
            variables['cols'],
            order === 'n',
            query,
          ),
        };
      }
      case 'RogoAsset': {
        return {
          assets: (variables['ids'] as string[]).flatMap((id) =>
            this.assetOf(id) === undefined ? [] : [{ id, public_url: `${SIM_FILES}${id}` }],
          ),
        };
      }
      case 'RogoItemDetails':
      case 'RogoTicket':
      case 'RogoItemLinks': {
        return {
          items: this.listed(variables, query).flatMap((id) => {
            const item = this.items.get(id);
            return item === undefined ? [] : [this.shown(item, variables['cols'], query)];
          }),
        };
      }
      case 'RogoUpdates': {
        const limit = Number(variables['limit']);
        const end = limit * Number(variables['page']);
        return {
          items: this.listed(variables, query).flatMap((itemId) =>
            this.items.has(itemId)
              ? [
                  {
                    id: itemId,
                    updates: this.updates
                      .filter((update) => update.itemId === itemId)
                      .toReversed()
                      .slice(end - limit, end)
                      .map((update) => ({
                        id: update.id,
                        text_body: update.text,
                        created_at: update.createdAt,
                        creator_id: update.creatorId,
                      })),
                  },
                ]
              : [],
          ),
        };
      }
      case 'RogoCreateItem': {
        const id = this.nextId();
        this.addItem({
          id,
          groupId: String(variables['group']),
          boardId: String(variables['board']),
          name: String(variables['name']),
          creatorId: SIM.meId,
          values: jsonOf(variables['values']),
        });
        return { create_item: { id } };
      }
      case 'RogoCreateSubitem': {
        const id = this.nextId();
        this.addItem({
          id,
          parentId: String(variables['parent']),
          boardId: SIM.developmentBoard,
          name: String(variables['name']),
          creatorId: SIM.meId,
          values: jsonOf(variables['values']),
        });
        return { create_subitem: { id } };
      }
      case 'RogoSubitems': {
        const [parent] = variables['ids'] as string[];
        return {
          items: [
            {
              subitems: [...this.items.values()]
                .filter((item) => item.parentId === parent)
                .map((item) => this.shown(item, null, query)),
            },
          ],
        };
      }
      case 'RogoSetValues': {
        const item = this.items.get(String(variables['item']));
        if (item === undefined) return { change_multiple_column_values: null };
        const { name, ...values } = jsonOf(variables['values']);
        if (typeof name === 'string') item.name = name;
        item.values = { ...item.values, ...values };
        return { change_multiple_column_values: { id: item.id } };
      }
      case 'RogoComment': {
        const at = this.now();
        const mentions = (variables['mentions'] ?? []) as { id: string }[];
        this.addUpdate(String(variables['item']), {
          creatorId: SIM.meId,
          text: [...mentions.map((mention) => `@${mention.id}`), String(variables['body'])].join(
            ' ',
          ),
          at,
        });
        return {
          create_update: { id: this.updates.at(-1)?.id, created_at: at.toISOString() },
        };
      }
      default: {
        throw new Error(`The simulator does not know ${operation}`);
      }
    }
  }
}
