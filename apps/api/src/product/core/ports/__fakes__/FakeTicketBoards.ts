import {
  type BoardAccess,
  changedLinks,
  type DevelopmentItemState,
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
  type TicketBoardFailure,
  type TicketBoards,
  type TicketCandidates,
  type TicketsRead,
  type TicketUpdate,
  ticketCandidates,
  ticketFrom,
  type UpdatesAsk,
  withMarker,
} from '../TicketBoards.port.js';

export interface FakeDevItem extends DevItem, Subitem {
  readonly state?: DevelopmentItemState;
  readonly description: string;
  readonly productItemId: string | null;
  readonly groupId: string | null;
  readonly ownerId: string | null;
}

export interface FakeBoardCall {
  readonly method: string;
  readonly itemId?: string;
  readonly operationId?: string;
  readonly values?: ItemValues;
}

export class FakeTicketBoards implements TicketBoards {
  readonly tickets = new Map<string, Ticket>();
  readonly ticketUpdatedAt = new Map<string, Date>();
  private readonly files = new Map<string, Buffer>();
  readonly devItems = new Map<string, FakeDevItem>();
  readonly updates = new Map<string, TicketUpdate[]>();
  readonly calls: FakeBoardCall[] = [];
  boards: DiscoveredBoard[] = [];
  meId = '900';
  now: () => Date = () => new Date();
  private readonly replies = new Map<string, unknown>();
  private lost = 0;
  private failing: TicketBoardFailure | null = null;
  private sequence = 7000;

  loseNextResponse(): void {
    this.lost += 1;
  }

  expireIdempotency(): void {
    this.replies.clear();
  }

  failNext(category: TicketBoardFailure): void {
    this.failing = category;
  }

  addTicket(ticket: Partial<Ticket> & { id: string }): Ticket {
    const added: Ticket = {
      name: `Ticket ${ticket.id}`,
      description: '',
      parent: null,
      parentChecked: false,
      childCount: 0,
      productItemIds: [],
      severity: null,
      creatorId: null,
      reporter: [],
      attachments: [],

      status: null,
      moduleItemIds: [],
      devItemIds: [],
      type: null,
      reporterId: null,
      createdAt: this.now(),
      ...ticket,
    };
    this.tickets.set(added.id, added);
    return added;
  }

  addDevItem(item: Partial<FakeDevItem> & { id: string }): FakeDevItem {
    const added: FakeDevItem = {
      name: `Item ${item.id}`,
      parentId: null,
      parentChecked: false,
      groupId: null,
      description: '',
      productItemId: null,
      creatorId: null,
      createdAt: this.now(),
      moduleItemIds: [],
      status: null,

      type: null,
      ticketIds: [],

      ownerId: null,

      ...item,
    };
    this.devItems.set(added.id, added);
    return added;
  }

  addUpdate(itemId: string, update: { authorId: string | null; text: string; at?: Date }): string {
    const id = this.nextId();
    this.updates.set(itemId, [
      ...(this.updates.get(itemId) ?? []),
      {
        id,
        marker: markerOf(update.text),
        authorId: update.authorId,
        createdAt: update.at ?? this.now(),
        text: update.text,
      },
    ]);
    return id;
  }

  discover(_token: string, boardIds: readonly string[]): Promise<DiscoveredBoard[]> {
    this.calls.push({ method: 'discover' });
    return this.read(() => {
      const boards = this.boards.filter((board) => boardIds.includes(board.id));
      const targets = new Set(
        boards.flatMap((board) =>
          board.columns
            .filter((column) => ['Product', 'Modules'].includes(column.title))
            .flatMap((column) => column.targetBoardIds),
        ),
      );
      return this.boards.filter((board) => boardIds.includes(board.id) || targets.has(board.id));
    });
  }

  me(conn: BoardAccess): Promise<{ id: string }> {
    this.calls.push({ method: 'me' });
    return this.read(() => ({ id: this.meId }), conn);
  }

  candidates(conn: BoardAccess, since: Date): Promise<TicketCandidates> {
    this.calls.push({ method: 'candidates' });
    return this.read(
      () =>
        ticketCandidates(
          [...this.tickets.values()].map((ticket) => ({
            ...ticket,
            updatedAt: this.ticketUpdatedAt.get(ticket.id) ?? ticket.createdAt,
          })),
          since,
          1,
          false,
        ),
      conn,
    );
  }

  ticketsUnder(conn: BoardAccess, parentId: string, limit: number): Promise<Ticket[]> {
    this.calls.push({ method: 'ticketsUnder', itemId: parentId });
    return this.read(
      () =>
        [...this.tickets.values()]
          .filter((ticket) => ticket.parent?.id === parentId)
          .slice(0, limit),
      conn,
    );
  }

  addAttachment(
    ticketId: string,
    attachment: { id: string; name: string; extension: string; content: Buffer },
  ): void {
    const ticket = this.tickets.get(ticketId);
    if (ticket === undefined) throw new Error(`No ticket ${ticketId}`);
    const { content, ...listed } = attachment;
    this.tickets.set(ticketId, {
      ...ticket,
      attachments: [...ticket.attachments, { ...listed, size: content.length }],
    });
    this.files.set(attachment.id, content);
  }

  attachment(
    conn: BoardAccess,
    ticketId: string,
    attachmentId: string,
  ): Promise<TicketAttachmentContent | null> {
    this.calls.push({ method: 'attachment', itemId: ticketId });
    return this.read(() => {
      const listed = this.tickets.get(ticketId)?.attachments.find((one) => one.id === attachmentId);
      const content = this.files.get(attachmentId);
      if (listed === undefined || content === undefined) return null;
      if (content.length > TICKET_ATTACHMENT_MAX_BYTES)
        throw new TicketBoardError('rejected_value', 'The attachment is too large to read.');
      return { name: listed.name, extension: listed.extension, content };
    }, conn);
  }

  ticket(conn: BoardAccess, id: string): Promise<Ticket | null> {
    this.calls.push({ method: 'ticket', itemId: id });
    return this.read(() => ticketFrom(this.found([id]), id), conn);
  }

  ticketsRead(conn: BoardAccess, ids: readonly string[]): Promise<TicketsRead> {
    this.calls.push({ method: 'ticketsRead' });
    return this.read(() => this.found(ids), conn);
  }

  private found(ids: readonly string[]): TicketsRead {
    return {
      tickets: new Map(
        ids.flatMap((id) => {
          const ticket = this.tickets.get(id);
          return ticket && !this.devItems.has(id) ? [[id, ticket] as const] : [];
        }),
      ),
      elsewhere: new Set(ids.filter((id) => this.devItems.has(id))),
    };
  }

  updatesSince(conn: BoardAccess, itemId: string, at: Date): Promise<TicketUpdate[]> {
    this.calls.push({ method: 'updatesSince', itemId });
    return this.read(() => this.after({ itemId, at }), conn);
  }

  updatesSinceEach(conn: BoardAccess, asks: readonly UpdatesAsk[]) {
    this.calls.push({ method: 'updatesSinceEach' });
    return this.read(() => new Map(asks.map((ask) => [ask.itemId, this.after(ask)])), conn);
  }

  private after({ itemId, at }: UpdatesAsk): TicketUpdate[] {
    return (this.updates.get(itemId) ?? [])
      .filter((update) => update.createdAt.getTime() > at.getTime())
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  openDevItems(conn: BoardAccess): Promise<DevItem[]> {
    this.calls.push({ method: 'openDevItems' });
    return this.read(
      () =>
        [...this.devItems.values()]
          .filter((item) => item.status === null || !conn.closedLabels.includes(item.status))
          .map((item) => devItemOf(item)),
      conn,
    );
  }

  createSubitem(
    conn: BoardAccess,
    parentItemId: string,
    draft: SubitemDraft,
    operationId: string,
  ): Promise<{ id: string }> {
    this.calls.push({ method: 'createSubitem', itemId: parentItemId, operationId });
    return this.create(conn, draft, parentItemId, null, operationId);
  }
  createItem(conn: BoardAccess, draft: SubitemDraft, groupId: string, operationId: string) {
    this.calls.push({ method: 'createItem', operationId });
    return this.create(conn, draft, null, groupId, operationId);
  }
  private create(
    conn: BoardAccess,
    draft: SubitemDraft,
    parentItemId: string | null,
    groupId: string | null,
    operationId: string,
  ) {
    return this.write(conn, operationId, () => {
      if (parentItemId) {
        const parent = this.devItems.get(parentItemId);
        const discovered = this.boards.some(
          (board) =>
            board.id === conn.developmentBoardId &&
            board.items.some((item) => item.id === parentItemId),
        );
        if (parent?.parentId || (!parent && !discovered))
          throw new TicketBoardError('rejected_value', 'Choose a top-level Development item.');
      }
      const id = this.nextId();
      this.addDevItem({
        id,
        parentId: parentItemId,
        groupId,
        description: draft.description ?? '',
        status: draft.status ?? null,
        productItemId: draft.productItemId ?? null,
        creatorId: this.meId,
        name: draft.name,
        ownerId: draft.ownerId,
        type: draft.type,
        moduleItemIds: [draft.moduleItemId],
      });
      return { id };
    });
  }
  developmentItemState(conn: BoardAccess, id: string) {
    this.calls.push({ method: 'developmentItemState', itemId: id });
    return this.read(() => {
      const item = this.devItems.get(id);
      return item ? (item.state ?? 'active') : ('unavailable' as const);
    }, conn);
  }
  itemStatuses(conn: BoardAccess, ids: readonly string[]) {
    this.calls.push({ method: 'itemStatuses' });
    return this.read(
      () =>
        new Map(
          [...this.devItems.values()]
            .filter((item) => ids.includes(item.id) && (item.state ?? 'active') === 'active')
            .map((item) => [item.id, item.status]),
        ),
      conn,
    );
  }
  itemsCreatedSince(conn: BoardAccess, groupId: string, since: Date) {
    this.calls.push({ method: 'itemsCreatedSince' });
    return this.read(
      () =>
        [...this.devItems.values()]
          .filter((item) => item.groupId === groupId && !item.parentId && item.createdAt >= since)
          .map(({ id, creatorId, createdAt }) => ({ id, creatorId, createdAt })),
      conn,
    );
  }
  setTicketText(
    conn: BoardAccess,
    ticketId: string,
    text: { name: string; detail: string },
    operationId: string,
  ) {
    this.calls.push({ method: 'setTicketText', itemId: ticketId, operationId });
    return this.write(conn, operationId, () => {
      const ticket = this.tickets.get(ticketId);
      if (!ticket) throw new TicketBoardError('not_found', 'No ticket.');
      this.tickets.set(ticketId, { ...ticket, name: text.name, description: text.detail });
    });
  }
  subitemsOf(conn: BoardAccess, parentItemId: string, since: Date): Promise<Subitem[]> {
    this.calls.push({ method: 'subitemsOf', itemId: parentItemId });
    return this.read(
      () =>
        [...this.devItems.values()]
          .filter((item) => item.parentId === parentItemId && item.createdAt >= since)
          .map(({ id, creatorId, createdAt }) => ({ id, creatorId, createdAt })),
      conn,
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
    if (!ids) return;
    this.calls.push({ method: 'setTicketLinks', itemId: ticketId, operationId });
    return this.write(conn, operationId, () => {
      this.tickets.set(ticketId, { ...ticket, devItemIds: ids });
      for (const item of this.devItems.values()) {
        const ticketIds = changedLinks(
          item.ticketIds,
          ids.includes(item.id) ? { add: [ticketId], remove: [] } : { add: [], remove: [ticketId] },
        );
        if (ticketIds) this.devItems.set(item.id, { ...item, ticketIds });
      }
    });
  }
  private applyValues(itemId: string, values: ItemValues) {
    if (values.on === 'devItem') {
      const item = this.devItems.get(itemId);
      if (!item) throw new TicketBoardError('not_found', 'No Development item.');
      this.devItems.set(itemId, { ...item, status: values.status ?? item.status });
      return;
    }
    const ticket = this.tickets.get(itemId);
    if (!ticket) throw new TicketBoardError('not_found', 'No ticket.');
    this.tickets.set(itemId, {
      ...ticket,
      status: values.status ?? ticket.status,
      type: values.type ?? ticket.type,
      productItemIds: values.productItemIds ?? ticket.productItemIds,
      severity: values.severity ?? ticket.severity,
      moduleItemIds:
        values.moduleItemIds ??
        (values.moduleItemId ? [values.moduleItemId] : ticket.moduleItemIds),
    });
  }
  setColumns(
    conn: BoardAccess,
    itemId: string,
    values: ItemValues,
    operationId: string,
  ): Promise<void> {
    this.calls.push({ method: 'setColumns', itemId, operationId, values });
    return this.write(conn, operationId, () => {
      this.applyValues(itemId, values);
    });
  }
  comment(
    conn: BoardAccess,
    itemId: string,
    body: string,
    mentionUserIds: readonly string[],
    operationId: string,
  ): Promise<PostedComment> {
    this.calls.push({ method: 'comment', itemId, operationId });
    return this.write(conn, operationId, () => {
      const createdAt = this.now();
      const mentions = mentionUserIds.map((userId) => `@${userId} `).join('');
      const id = this.addUpdate(itemId, {
        authorId: this.meId,
        text: withMarker(`${mentions}${body}`, operationId),
        at: createdAt,
      });
      return { id, createdAt };
    });
  }

  private nextId(): string {
    this.sequence += 1;
    return String(this.sequence);
  }

  private refuse(conn?: BoardAccess): void {
    if (conn?.tokenSealed === null)
      throw new TicketBoardError('no_token', 'The connection has no token.');
    if (this.failing !== null) {
      const category = this.failing;
      this.failing = null;
      throw new TicketBoardError(category, `Monday failed (${category}).`);
    }
  }

  private read<T>(answer: () => T, conn?: BoardAccess): Promise<T> {
    try {
      this.refuse(conn);
      return Promise.resolve(answer());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private write<T>(conn: BoardAccess, operationId: string, apply: () => T): Promise<T> {
    try {
      this.refuse(conn);
      if (this.replies.has(operationId)) return Promise.resolve(this.replies.get(operationId) as T);
      const result = apply();
      this.replies.set(operationId, result);
      if (this.lost > 0) {
        this.lost -= 1;
        throw new TicketBoardError('unavailable', 'The reply was lost.');
      }
      return Promise.resolve(result);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
}

function devItemOf(item: FakeDevItem): DevItem {
  return {
    id: item.id,
    name: item.name,
    parentId: item.parentId,
    parentChecked: item.parentChecked,
    moduleItemIds: item.moduleItemIds,
    status: item.status,
    description: item.description,
    type: item.type,
    ticketIds: item.ticketIds,
  };
}
