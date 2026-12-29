import { describe, expect, it } from 'vitest';

import {
  type BoardAccess,
  TicketBoardError,
  type TicketBoards,
} from '../../src/product/core/ports/TicketBoards.port.js';

export interface TicketBoardsHarness {
  port: TicketBoards;
  conn: BoardAccess;

  token: string;
  meId: string;
  seedTicket(ticket: {
    parentId?: string;
    parentChecked?: boolean;
    childCount?: number;
    id: string;
    name?: string;
    description?: string;
    creatorId?: string;
    email?: string;
    attachments?: { id: string; name: string; extension: string; content: Buffer }[];
    status?: string;
    createdAt: Date;
    updatedAt?: Date;
  }): void;
  seedDevItem(item: {
    parentId?: string;
    id: string;
    name?: string;
    description?: string;
    ticketIds?: string[];
    status?: string;
  }): void;
  seedUpdate(itemId: string, update: { authorId: string | null; text: string; at: Date }): void;
  devItem(id: string): {
    ownerId: string | null;
  } | null;
  loseNextResponse(): void;
}

const T0 = new Date('2026-12-01T10:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const PNG = {
  id: '9101',
  name: 'export.png',
  extension: 'png',
  content: Buffer.from('89504e470d0a1a0a010203', 'hex'),
};
const DRAFT = { name: 'Export fails', moduleItemId: '805', ownerId: '41', type: 'Bug' };
export function describeTicketBoardsContract(
  name: string,
  factory: () => TicketBoardsHarness,
): void {
  describe(`TicketBoards contract — ${name}`, () => {
    it('answers the token’s own user', async () => {
      const h = factory();
      expect(await h.port.me(h.conn)).toEqual({ id: h.meId });
    });

    it('reads an attachment of the ticket by id, and nothing for an id the ticket does not have', async () => {
      const h = factory();
      h.seedTicket({ id: '501', attachments: [PNG], createdAt: at(1) });
      h.seedTicket({ id: '502', createdAt: at(1) });
      expect(await h.port.attachment(h.conn, '501', PNG.id)).toEqual({
        name: 'export.png',
        extension: 'png',
        content: PNG.content,
      });
      expect(await h.port.attachment(h.conn, '502', PNG.id)).toBeNull();
      expect(await h.port.attachment(h.conn, '501', '9999')).toBeNull();
    });

    it('lists only tickets created after the time given whose Status is blank or mapped as untriaged, oldest first', async () => {
      const h = factory();
      h.seedTicket({ id: '501', createdAt: at(-5) });
      h.seedTicket({ id: '502', createdAt: at(2) });
      h.seedTicket({ id: '503', createdAt: at(1), status: 'Not Started' });
      h.seedTicket({ id: '504', createdAt: at(3), status: 'Triaged' });
      h.seedTicket({ id: '505', createdAt: at(4), status: 'Deferred' });
      h.seedTicket({ id: '506', createdAt: at(5), status: 'Withdrawn' });
      const result = await h.port.candidates(h.conn, T0);
      expect(result.skipped).toEqual(
        expect.arrayContaining([
          { id: '501', updatedAt: at(-5), reason: 'before_cutoff' },
          { id: '504', updatedAt: at(3), reason: 'status' },
        ]),
      );
      expect(result.candidates).toEqual([
        { id: '503', createdAt: at(1), updatedAt: at(1), status: 'Not Started' },
        { id: '502', createdAt: at(2), updatedAt: at(2), status: null },
      ]);
    });

    it('gives each candidate the time it was last changed', async () => {
      const h = factory();
      h.seedTicket({ id: '501', createdAt: at(1), updatedAt: at(9) });
      expect((await h.port.candidates(h.conn, T0)).candidates).toEqual([
        { id: '501', createdAt: at(1), updatedAt: at(9), status: null },
      ]);
    });

    it('reads a ticket’s name, description, creator, reporter fields and attachments', async () => {
      const h = factory();
      h.seedTicket({
        id: '501',
        name: 'Cannot export',
        description: 'The export stops at 1000 rows.',
        creatorId: '77',
        email: 'ada@bank.example',
        attachments: [PNG],
        createdAt: at(1),
      });
      expect(await h.port.ticket(h.conn, '501')).toEqual({
        id: '501',
        name: 'Cannot export',
        description: 'The export stops at 1000 rows.',
        parent: null,
        parentChecked: false,
        childCount: 0,
        severity: null,
        productItemIds: [],
        creatorId: '77',
        reporter: [{ title: 'Reporter email', text: 'ada@bank.example' }],
        attachments: [
          { id: PNG.id, name: 'export.png', extension: 'png', size: PNG.content.length },
        ],
        devItemIds: [],
        moduleItemIds: [],
        reporterId: null,
        type: null,
        status: null,

        createdAt: at(1),
      });
      expect(await h.port.ticket(h.conn, '599')).toBeNull();
    });

    it('lists an item’s updates after a time, each with its author, oldest first', async () => {
      const h = factory();
      h.seedTicket({ id: '501', createdAt: at(1) });
      h.seedUpdate('501', { authorId: '77', text: 'before', at: at(2) });
      h.seedUpdate('501', { authorId: h.meId, text: 'a question', at: at(4) });
      h.seedUpdate('501', { authorId: '77', text: 'an answer', at: at(6) });
      const updates = await h.port.updatesSince(h.conn, '501', at(3));
      expect(
        updates.map(({ authorId, text, createdAt }) => ({ authorId, text, createdAt })),
      ).toEqual([
        { authorId: h.meId, text: 'a question', createdAt: at(4) },
        { authorId: '77', text: 'an answer', createdAt: at(6) },
      ]);
    });

    it('reads many tickets at once, naming those on another board and leaving out the missing', async () => {
      const h = factory();
      const ids = Array.from({ length: 30 }, (_, i) => String(501 + i));
      for (const id of ids) h.seedTicket({ id, createdAt: at(1) });
      h.seedDevItem({ id: '711' });
      const read = await h.port.ticketsRead(h.conn, [...ids, '711', '999']);
      expect([...read.tickets.keys()]).toEqual(ids);
      expect(read.tickets.get('501')).toEqual(await h.port.ticket(h.conn, '501'));
      expect([...read.elsewhere]).toEqual(['711']);
    });

    it('lists the updates of many items, each after its own time', async () => {
      const h = factory();
      for (const id of ['501', '502', '503']) h.seedTicket({ id, createdAt: at(1) });
      h.seedUpdate('501', { authorId: '77', text: 'one', at: at(2) });
      h.seedUpdate('501', { authorId: '77', text: 'two', at: at(4) });
      h.seedUpdate('502', { authorId: '77', text: 'three', at: at(2) });
      const read = await h.port.updatesSinceEach(h.conn, [
        { itemId: '501', at: at(3) },
        { itemId: '502', at: at(1) },
        { itemId: '503', at: at(1) },
      ]);
      expect([...read].map(([id, updates]) => [id, updates.map((u) => u.text)])).toEqual([
        ['501', ['two']],
        ['502', ['three']],
        ['503', []],
      ]);
    });

    it('creates only one child on repeated calls and exposes no structural changes', async () => {
      const h = factory();
      expect(h.port).not.toHaveProperty('moveItem');
      expect(h.port).not.toHaveProperty('deleteItem');
      expect(h.port).not.toHaveProperty('ensureColumns');
      h.seedDevItem({ id: '601', description: 'Rewrite the statement export.' });
      const create = () => h.port.createSubitem(h.conn, '601', DRAFT, 'create');
      const first = await create();
      expect(await create()).toEqual(first);
      const items = await h.port.openDevItems(h.conn);
      expect(items).toHaveLength(2);
      expect(items).toContainEqual(expect.objectContaining({ id: first.id, parentId: '601' }));
      expect(items).toContainEqual(
        expect.objectContaining({
          id: '601',
          parentId: null,
          description: 'Rewrite the statement export.',
        }),
      );
    });
    it('returns only leaves at every level, including a child of a grouping ticket', async () => {
      const h = factory();
      h.seedTicket({ id: '510', name: 'Visuals', createdAt: at(1), childCount: 1 });
      h.seedTicket({ id: '511', createdAt: at(2), parentId: '510' });
      h.seedTicket({ id: '512', createdAt: at(3), parentChecked: true });
      expect((await h.port.candidates(h.conn, T0)).candidates.map((item) => item.id)).toEqual([
        '511',
      ]);
      expect((await h.port.ticket(h.conn, '510'))?.childCount).toBeGreaterThan(0);
      expect((await h.port.ticket(h.conn, '511'))?.parent).toEqual({ id: '510', name: 'Visuals' });
      expect(await h.port.ticket(h.conn, '512')).toMatchObject({ parentChecked: true });
    });
    it('reads the tickets under a parent, up to the limit', async () => {
      const h = factory();
      h.seedTicket({ id: '520', name: 'Visuals', createdAt: at(1) });
      h.seedTicket({ id: '521', name: 'Mapper', createdAt: at(2), parentId: '520' });
      h.seedTicket({ id: '522', name: 'Charts', createdAt: at(3), parentId: '520' });
      h.seedTicket({ id: '523', createdAt: at(4) });
      const under = await h.port.ticketsUnder(h.conn, '520', 10);
      expect(under.map((ticket) => ticket.id).toSorted((a, b) => a.localeCompare(b))).toEqual([
        '521',
        '522',
      ]);
      expect(under[0]?.parent).toEqual({ id: '520', name: 'Visuals' });
      expect(await h.port.ticketsUnder(h.conn, '520', 1)).toHaveLength(1);
      expect(await h.port.ticketsUnder(h.conn, '523', 10)).toEqual([]);
    });
    it('creates once in the group and refuses grandchildren', async () => {
      const h = factory();
      const draft = { ...DRAFT, description: 'Fix export', status: 'Queued', productItemId: '31' };
      const create = () => h.port.createItem(h.conn, draft, 'new', 'top');
      h.loseNextResponse();
      await expect(create()).rejects.toMatchObject({ category: 'unavailable' });
      const { id } = await create();
      expect(h.devItem(id)?.ownerId).toBe('41');
      expect(await h.port.itemsCreatedSince(h.conn, 'new', new Date(0))).toEqual([
        expect.objectContaining({ id }),
      ]);
      expect(await h.port.itemsCreatedSince(h.conn, 'other', new Date(0))).toEqual([]);
      const child = await h.port.createSubitem(h.conn, id, draft, 'child');
      await expect(h.port.createSubitem(h.conn, child.id, draft, 'grandchild')).rejects.toThrow();
      expect(await h.port.openDevItems(h.conn)).toHaveLength(2);
      expect(await h.port.itemStatuses(h.conn, [id, child.id])).toEqual(
        new Map([
          [id, 'Queued'],
          [child.id, 'Queued'],
        ]),
      );
    });
    it('writes name and Detail together and reads Product and Severity', async () => {
      const h = factory();
      h.seedTicket({ id: '501', createdAt: at(1) });
      const text = { name: 'Short', detail: 'Original text' };
      await h.port.setTicketText(h.conn, '501', text, 'summary');
      await h.port.setTicketText(h.conn, '501', text, 'summary');
      await h.port.setColumns(
        h.conn,
        '501',
        { on: 'ticket', severity: 'Major', productItemIds: ['31'] },
        'extra',
      );
      expect(await h.port.ticket(h.conn, '501')).toMatchObject({
        name: text.name,
        description: text.detail,
        severity: 'Major',
        productItemIds: ['31'],
      });
    });
    it('leaves done and canceled items out of the open Development items', async () => {
      const h = factory();
      h.seedDevItem({ id: '601' });
      h.seedDevItem({ id: '602', status: 'Deferred' });
      h.seedDevItem({ id: '603', status: 'Done' });
      h.seedDevItem({ id: '604', status: 'Canceled' });
      h.seedDevItem({ id: '605', status: 'Building' });
      expect(await h.port.developmentItemState(h.conn, '603')).toBe('active');
      expect(await h.port.developmentItemState(h.conn, '999')).toBe('unavailable');
      expect(await h.port.itemStatuses(h.conn, ['603', '604', '999'])).toEqual(
        new Map([
          ['603', 'Done'],
          ['604', 'Canceled'],
        ]),
      );
      expect(
        (await h.port.openDevItems(h.conn))
          .map((item) => item.id)
          .toSorted((a, b) => a.localeCompare(b)),
      ).toEqual(['601', '605']);
    });

    it('reads the development-side tickets and mirrors a mapped status', async () => {
      const h = factory();
      h.seedDevItem({ id: '601', ticketIds: ['501'] });
      await h.port.setColumns(
        h.conn,
        '601',
        { on: 'devItem', status: 'In progress' },
        'dev-status',
      );
      expect(await h.port.openDevItems(h.conn)).toMatchObject([
        { id: '601', ticketIds: ['501'], status: 'In progress' },
      ]);
    });
    it('posts a comment once per operation id and answers when it was posted, as the token’s user', async () => {
      const h = factory();
      h.seedTicket({ id: '501', createdAt: at(1) });
      const posted = await h.port.comment(h.conn, '501', 'What did you expect?', ['77'], 'op-ask');
      const again = await h.port.comment(h.conn, '501', 'What did you expect?', ['77'], 'op-ask');
      expect(again).toEqual(posted);
      const updates = await h.port.updatesSince(h.conn, '501', new Date(0));
      expect(updates).toHaveLength(1);
      expect(updates[0]).toMatchObject({
        marker: 'op-ask',
        id: posted.id,
        authorId: h.meId,
        createdAt: posted.createdAt,
      });
      expect(updates[0]?.text).toContain('What did you expect?');
    });

    it('rejects a typed ticket on Development', async () => {
      const h = factory();
      h.seedDevItem({ id: '711' });
      await expect(h.port.ticket(h.conn, '711')).rejects.toMatchObject({
        category: 'TICKET_NOT_ON_BOARD',
      });
    });
    it('replays a lost subitem create with its owner, module and parent, and lists only children since the cutoff', async () => {
      const h = factory();
      h.seedDevItem({ id: '711' });
      const draft = { name: 'Submit', ownerId: '42', moduleItemId: '805', type: 'Bug' };
      const create = () => h.port.createSubitem(h.conn, '711', draft, 'sub-1');
      h.loseNextResponse();
      await expect(create()).rejects.toMatchObject({ category: 'unavailable' });
      const { id } = await create();
      expect(h.devItem(id)?.ownerId).toBe('42');
      expect(await h.port.openDevItems(h.conn)).toContainEqual(
        expect.objectContaining({ id, parentId: '711', moduleItemIds: ['805'] }),
      );
      const children = await h.port.subitemsOf(h.conn, '711', new Date(0));
      expect(children).toEqual([{ id, creatorId: h.meId, createdAt: expect.any(Date) }]);
      expect(await h.port.subitemsOf(h.conn, '711', new Date('2100-01-01'))).toEqual([]);
    });
    it('preserves unrelated links while adding and removing ids, fills fields and writes mapped status labels', async () => {
      const h = factory();
      h.seedTicket({ id: '501', createdAt: at(1) });
      await h.port.setTicketLinks(h.conn, '501', { add: ['601', '602'], remove: [] }, 'links1');
      await h.port.setTicketLinks(
        h.conn,
        '501',
        { add: ['602', '603'], remove: ['601'] },
        'links2',
      );
      await h.port.setColumns(
        h.conn,
        '501',
        { on: 'ticket', moduleItemId: '805', status: 'Triaged', type: 'Bug' },
        'fields',
      );
      expect(await h.port.ticket(h.conn, '501')).toMatchObject({
        moduleItemIds: ['805'],
        devItemIds: ['602', '603'],
        type: 'Bug',
        status: 'Triaged',
      });
    });
    it('discovers the boards’ columns with a token before any connection exists', async () => {
      const h = factory();
      const boards = await h.port.discover(h.token, [
        h.conn.ticketsBoardId,
        h.conn.developmentBoardId,
      ]);
      expect(boards.map((board) => board.id)).toEqual([
        h.conn.ticketsBoardId,
        h.conn.developmentBoardId,
      ]);
      const development = boards[1];
      expect(development?.groups).toContainEqual({ id: 'new', name: 'New' });
      expect(development?.users).toContainEqual({ id: h.meId, name: 'Owner' });
      expect(development?.users.map((user) => user.id)).not.toContain('9999');
      expect(development?.columns.find((c) => c.id === h.conn.columns.devTickets)).toMatchObject({
        type: 'board_relation',
      });
      expect(development?.columns.find((c) => c.id === h.conn.columns.devType)?.labels).toEqual([
        'Bug',
        'Feature',
      ]);
    });

    it('refuses a connection that has no token', async () => {
      const h = factory();
      const tokenless = { ...h.conn, tokenSealed: null };
      await expect(h.port.me(tokenless)).rejects.toBeInstanceOf(TicketBoardError);
      await expect(h.port.candidates(tokenless, T0)).rejects.toMatchObject({
        category: 'no_token',
      });
      await expect(
        h.port.createSubitem(tokenless, '601', DRAFT, 'op-create'),
      ).rejects.toMatchObject({
        category: 'no_token',
      });
    });
  });
}
