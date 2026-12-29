import { describe, expect, it, vi } from 'vitest';

import { getLogger } from '../../src/logger.js';
import { type BoardAccess, stopsBoard } from '../../src/product/core/ports/TicketBoards.port.js';
import {
  MONDAY_API_VERSION,
  MondayTicketBoards,
} from '../../src/product/infrastructure/monday/MondayTicketBoards.js';
import { SecretBox } from '../../src/shared/core/domain/secrets.js';
import { never } from '../_helpers/decide-fakes.js';
import { MondaySimulator, SIM } from './monday-simulator.js';
import { describeTicketBoardsContract } from './TicketBoards.contract.js';

const secrets = new SecretBox('the connector key of the specs');
const T0 = new Date('2026-12-01T10:00:00.000Z');

function connOf(columns: BoardAccess['columns']): BoardAccess {
  return {
    id: 'conn-1',
    closedLabels: ['Done', 'Canceled', 'Deferred'],
    triageLabels: {
      untriaged: ['Not Started'],
      triaged: 'Triaged',
      duplicate: 'Duplicate',
      done: 'Done',
    },
    ticketsBoardId: SIM.ticketsBoard,
    developmentBoardId: SIM.developmentBoard,
    columns,
    tokenSealed: secrets.seal(SIM.token),
  };
}

function adapterOn(sim: MondaySimulator, sleeps: number[] = [], timeoutMs = 15_000) {
  return new MondayTicketBoards({
    secrets,
    fetch: sim.fetch,
    timeoutMs,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });
}

describe.each([
  ['Monday adapter on a simulated api', () => new MondaySimulator()],
  [
    'Monday adapter with a roll-up Development Status',
    () => new MondaySimulator().rollUpDevStatus(),
  ],
])('%s', (name, simulator) => {
  describeTicketBoardsContract(name, () => {
    const sim = simulator();
    const port = adapterOn(sim);
    return {
      port,
      conn: connOf(SIM.columns),

      token: SIM.token,
      meId: SIM.meId,
      seedTicket: (ticket) => {
        sim.addItem({
          id: ticket.id,
          ...(ticket.parentId && { parentId: ticket.parentId }),
          ...(ticket.childCount !== undefined && { childCount: ticket.childCount }),
          boardId: SIM.ticketsBoard,
          createdAt: ticket.createdAt.toISOString(),
          ...(ticket.updatedAt && { updatedAt: ticket.updatedAt.toISOString() }),
          creatorId: ticket.creatorId ?? null,
          assets: ticket.attachments ?? [],
          ...(ticket.name !== undefined && { name: ticket.name }),
          values: {
            [SIM.columns.ticketParent]: ticket.parentChecked ?? false,
            ...(ticket.description !== undefined && { long_text_details: ticket.description }),
            ...(ticket.email !== undefined && { text_email: ticket.email }),
            ...(ticket.status !== undefined && {
              [SIM.columns.ticketStatus]: { label: ticket.status },
            }),
          },
        });
      },
      seedDevItem: (item) => {
        sim.addItem({
          id: item.id,
          ...(item.parentId && { parentId: item.parentId }),
          boardId: SIM.developmentBoard,
          ...(item.name !== undefined && { name: item.name }),
          values: {
            ...(item.description !== undefined && {
              [SIM.columns.devDescription]: item.description,
            }),
            ...(item.ticketIds !== undefined && {
              [SIM.columns.devTickets]: { item_ids: item.ticketIds.map(Number) },
            }),
            ...(item.status !== undefined && {
              [SIM.columns.devStatus]: { label: item.status },
            }),
          },
        });
      },
      seedUpdate: (itemId, update) => {
        sim.addUpdate(itemId, { creatorId: update.authorId, text: update.text, at: update.at });
      },
      devItem: (id) => {
        const item = sim.items.get(id);
        if (item === undefined) return null;
        const owner = item.values[SIM.columns.devOwner] as
          | { personsAndTeams: { id: number }[] }
          | undefined;
        return {
          ownerId: owner === undefined ? null : String(owner.personsAndTeams[0]?.id),
        };
      },
      loseNextResponse: () => {
        sim.loseNextResponse();
      },
    };
  });
});

const limited = () => new Response('{}', { status: 429, headers: { 'retry-after': '3' } });

describe('MondayTicketBoards', () => {
  const conn = connOf(SIM.columns);

  it('skips a ticket with children when the Tickets board has no Parent column', async () => {
    const sim = new MondaySimulator();
    const withoutParent = { ...SIM.columns, ticketParent: undefined };
    const createdAt = new Date(T0.getTime() + 60_000).toISOString();
    sim.addItem({ id: '510', boardId: SIM.ticketsBoard, createdAt, childCount: 1 });
    sim.addItem({ id: '511', boardId: SIM.ticketsBoard, createdAt, parentId: '510' });
    const found = await adapterOn(sim).candidates(connOf(withoutParent), T0);
    expect(found.candidates.map((item) => item.id)).toEqual(['511']);
  });

  it('discovers roll-up columns with the rest of the board', async () => {
    const boards = await adapterOn(new MondaySimulator()).discover(SIM.token, [
      SIM.ticketsBoard,
      SIM.developmentBoard,
    ]);
    const development = boards.find((board) => board.id === SIM.developmentBoard);
    expect(development?.columns.map((column) => column.id)).toEqual(
      expect.arrayContaining([SIM.columns.devOwner, SIM.columns.devType, SIM.columns.devStatus]),
    );
  });

  it('sends the token, the api version and, on a mutation only, the operation id as idempotency key', async () => {
    const sim = new MondaySimulator();
    const port = adapterOn(sim);
    sim.addItem({ id: '501', boardId: SIM.ticketsBoard });
    await port.me(conn);
    await port.setColumns(conn, '501', { on: 'ticket', status: 'Triaged' }, 'op-1');
    expect(sim.requests.map((request) => request.headers)).toEqual([
      expect.objectContaining({ authorization: SIM.token, 'api-version': MONDAY_API_VERSION }),
      expect.objectContaining({ authorization: SIM.token, 'idempotency-key': 'op-1' }),
    ]);
    expect(sim.requests[0]?.headers).not.toHaveProperty('idempotency-key');
  });

  it('identifies a partner using a reciprocal subitem link without listing the subitem as a parent', async () => {
    const sim = new MondaySimulator();
    sim.addItem({ id: '701', boardId: SIM.developmentBoard });
    sim.addItem({
      id: '702',
      parentId: '701',
      boardId: SIM.developmentBoard,
      values: { [SIM.columns.devTickets]: { item_ids: [501] } },
    });
    sim.addItem({
      id: '501',
      boardId: SIM.ticketsBoard,
      values: { [SIM.columns.ticketDevelopment]: { item_ids: [702] } },
    });
    const [tickets, development] = await adapterOn(sim).discover(SIM.token, [
      SIM.ticketsBoard,
      SIM.developmentBoard,
    ]);
    expect(development?.items.map((item) => item.id)).toEqual(['701']);
    expect(
      tickets?.columns.find((column) => column.id === SIM.columns.ticketDevelopment)
        ?.partnerColumnId,
    ).toBe(SIM.columns.devTickets);
    expect(
      development?.columns.find((column) => column.id === SIM.columns.devTickets)?.partnerColumnId,
    ).toBe(SIM.columns.ticketDevelopment);
  });
  it('pages through the Tickets board until it reaches tickets older than the time given', async () => {
    const sim = new MondaySimulator();
    sim.pageSize = 2;
    for (let n = 0; n < 7; n += 1)
      sim.addItem({
        id: String(500 + n),
        boardId: SIM.ticketsBoard,
        createdAt: new Date(T0.getTime() + (n - 2) * 60_000).toISOString(),
      });
    const found = await adapterOn(sim).candidates(conn, T0);
    expect(found).toMatchObject({ pages: 3, truncated: false });
    expect(found.candidates.map((ticket) => ticket.id)).toEqual(['503', '504', '505', '506']);
    expect(sim.requests.map((request) => request.operation)).toEqual([
      'RogoCandidates',
      'RogoCandidatesNext',
      'RogoCandidatesNext',
    ]);
  });

  it('reads all ticket levels and writes only the mapped Detail with the name', async () => {
    const sim = new MondaySimulator();
    sim.boards
      .get(SIM.ticketsBoard)
      ?.columns.push({ id: 'other', title: 'Other', type: 'long_text', labels: [] });
    sim.addItem({
      id: '501',
      boardId: SIM.ticketsBoard,
      values: { other: 'Untouched', [SIM.columns.ticketDetail]: 'Existing' },
    });
    const port = adapterOn(sim);
    await port.candidates(conn, T0);
    expect(sim.requests[0]?.query).toContain('hierarchy_scope_config:"allItems"');
    expect((await port.ticket(conn, '501'))?.description).toBe('Existing');
    await port.setTicketText(conn, '501', { name: 'Short', detail: 'Original' }, 'text');
    expect(sim.requests.filter((r) => r.query.startsWith('mutation'))).toMatchObject([
      { operation: 'RogoSetValues', headers: { 'idempotency-key': 'text' } },
    ]);
    expect(sim.items.get('501')).toMatchObject({
      name: 'Short',
      values: { other: 'Untouched', [SIM.columns.ticketDetail]: { text: 'Original' } },
    });
  });
  it('creates only in the configured group or under a top-level Development item', async () => {
    const sim = new MondaySimulator();
    sim.pageSize = 1;
    const port = adapterOn(sim);
    const draft = {
      name: 'Request',
      ownerId: '42',
      moduleItemId: '805',
      type: null,
      status: 'Not Started',
      productItemId: '806',
      description: 'Implement',
    };
    sim.addItem({ id: '501', boardId: SIM.ticketsBoard });
    await expect(port.createSubitem(conn, '501', draft, 'foreign')).rejects.toThrow();
    const { id } = await port.createItem(conn, draft, 'new', 'top');
    const child = await port.createSubitem(conn, id, draft, 'child');
    await expect(port.createSubitem(conn, child.id, draft, 'deep')).rejects.toThrow();
    for (const item of [id, child.id]) {
      expect(sim.textOf(item, SIM.columns.devDescription)).toBe('Implement');
      expect(sim.textOf(item, SIM.columns.devStatus)).toBe('Not Started');
      expect(sim.linkedOf(item, SIM.columns.devProduct)).toEqual(['806']);
    }
    expect((await port.itemsCreatedSince(conn, 'new', new Date(0))).map((item) => item.id)).toEqual(
      [id],
    );
    const mutations = sim.requests.filter((r) => r.query.startsWith('mutation'));
    expect(mutations.map((r) => r.operation)).toEqual(['RogoCreateItem', 'RogoCreateSubitem']);
    for (const r of mutations) {
      expect(r.query).toContain('create_labels_if_missing: false');
      expect(r.query).not.toMatch(/move_|delete_|archive_/);
    }
  });
  it('pages through the Development board', async () => {
    const sim = new MondaySimulator();
    sim.pageSize = 2;
    for (let n = 0; n < 5; n += 1)
      sim.addItem({ id: String(600 + n), boardId: SIM.developmentBoard });
    expect(await adapterOn(sim).openDevItems(conn)).toHaveLength(5);
    expect(sim.requests).toHaveLength(3);
  });

  it('retries once after the seconds a complexity or rate-limit error names', async () => {
    const sim = new MondaySimulator();
    const sleeps: number[] = [];
    sim.replyNext(
      Response.json({
        errors: [
          {
            message: 'Complexity budget exhausted',
            extensions: { code: 'COMPLEXITY_BUDGET_EXHAUSTED', retry_in_seconds: 7 },
          },
        ],
      }),
    );
    expect(await adapterOn(sim, sleeps).me(conn)).toEqual({ id: SIM.meId });
    expect(sleeps).toEqual([7000]);
    expect(sim.requests).toHaveLength(2);
  });

  it('retries once after a 429 and then gives up as rate limited', async () => {
    const sim = new MondaySimulator();
    const sleeps: number[] = [];
    sim.replyNext(limited, limited);
    await expect(adapterOn(sim, sleeps).me(conn)).rejects.toMatchObject({
      category: 'rate_limited',
    });
    expect(sleeps).toEqual([3000]);
    expect(sim.requests).toHaveLength(2);
  });

  it('rejects an unknown label without trying to create one', async () => {
    const sim = new MondaySimulator();
    sim.replyNext(Response.json({ errors: [{ extensions: { code: 'ColumnValueException' } }] }));
    await expect(
      adapterOn(sim).setColumns(conn, '501', { on: 'ticket', status: 'Unknown' }, 'status'),
    ).rejects.toMatchObject({ category: 'rejected_value' });
  });
  it('a deleted item still exposes its old label but cannot complete a ticket', async () => {
    const sim = new MondaySimulator();
    const port = adapterOn(sim);
    const item = sim.addItem({
      id: '711',
      boardId: SIM.developmentBoard,
      state: 'deleted',
      values: { [SIM.columns.devStatus]: { label: 'Done' } },
    });
    await expect(
      port.setColumns(conn, '711', { on: 'devItem', status: 'Done' }, 'old'),
    ).rejects.toMatchObject({
      category: 'rejected_value',
      details: { errorCode: 'ColumnValueException', columnId: SIM.columns.devStatus },
    });
    expect(await port.itemStatuses(conn, ['711'])).toEqual(new Map());
    expect(sim.requests.at(-1)?.query).toContain('state');
    expect(await port.developmentItemState(conn, '711')).toBe('deleted');
    item.state = 'active';
    await port.setColumns(conn, '711', { on: 'devItem', status: 'Done' }, 'restored');
    expect((await port.itemStatuses(conn, ['711'])).get('711')).toBe('Done');
  });

  it('reads a roll-up status when the subitems agree and none when they differ', async () => {
    const sim = new MondaySimulator().rollUpDevStatus();
    const port = adapterOn(sim);
    const add = (id: string, status: string, parentId?: string) =>
      sim.addItem({
        id,
        boardId: SIM.developmentBoard,
        ...(parentId && { parentId }),
        values: { [SIM.columns.devStatus]: { label: status } },
      });
    add('720', 'Queued');
    add('721', 'Done', '720');
    const last = add('722', 'Building', '720');
    expect(await port.itemStatuses(conn, ['720', '721', '722'])).toEqual(
      new Map([
        ['720', null],
        ['721', 'Done'],
        ['722', 'Building'],
      ]),
    );
    expect((await port.openDevItems(conn)).map((item) => item.id)).toEqual(['720', '722']);
    last.values = { [SIM.columns.devStatus]: { label: 'Done' } };
    expect((await port.itemStatuses(conn, ['720'])).get('720')).toBe('Done');
    expect(await port.openDevItems(conn)).toEqual([]);
    const boards = await port.discover(SIM.token, [SIM.ticketsBoard, SIM.developmentBoard]);
    expect(boards.find((board) => board.id === SIM.developmentBoard)?.items).toMatchObject([
      { id: '720', status: 'Done' },
    ]);
  });

  it('retains only safe target metadata on a rejected status, then reads the accepted value back', async () => {
    const sim = new MondaySimulator();
    const port = adapterOn(sim);
    sim.addItem({ id: '711', boardId: SIM.developmentBoard });
    const info = vi.spyOn(getLogger(), 'info').mockReturnValue();
    try {
      const bad = await port
        .setColumns(conn, '711', { on: 'devItem', status: 'Private label' }, 'op')
        .catch((error: unknown) => error);
      const details = {
        operation: 'RogoSetValues',
        operationId: 'op',
        itemId: '711',
        connectionId: conn.id,
        boardId: SIM.developmentBoard,
        columnIds: [SIM.columns.devStatus],
        columnId: SIM.columns.devStatus,
        providerRequestId: 'sim-status',
        errorCode: 'InvalidStatusLabelException',
      };
      expect(bad).toMatchObject({ category: 'rejected_value', details });
      expect(stopsBoard(bad)).toBe(false);
      expect(info.mock.calls.at(-1)?.[0]).toMatchObject({
        history: { ...details, result: 'failed' },
      });
      const emitted = JSON.stringify([bad, info.mock.calls]);
      for (const value of [SIM.token, 'Private label', 'column_value', 'Rejected customer'])
        expect(emitted).not.toContain(value);
      expect(sim.textOf('711', SIM.columns.devStatus)).toBeNull();
      await port.setColumns(conn, '711', { on: 'devItem', status: 'Done' }, 'op');
      expect((await port.itemStatuses(conn, ['711'])).get('711')).toBe('Done');
    } finally {
      info.mockRestore();
    }
  });

  it('keeps attempted columns separate from the provider-identified column on a multiple write', async () => {
    const sim = new MondaySimulator();
    sim.addItem({ id: '501', boardId: SIM.ticketsBoard });
    await expect(
      adapterOn(sim).setColumns(
        conn,
        '501',
        { on: 'ticket', status: 'Bad label', severity: 'Major' },
        'multi',
      ),
    ).rejects.toMatchObject({
      details: {
        columnIds: [SIM.columns.ticketStatus, SIM.columns.ticketSeverity],
        columnId: SIM.columns.ticketStatus,
      },
    });
    expect(sim.textOf('501', SIM.columns.ticketSeverity)).toBeNull();
  });

  it.each([
    ['NewPrivateCode', 'invalid_reply', false],
    ['ResourceNotFoundException', 'not_found', false],
    ['ColumnValueException', 'rejected_value', false],
    ['UserUnauthorizedException', 'refused', true],
    ['COMPLEXITY_BUDGET_EXHAUSTED', 'rate_limited', true],
    ['INTERNAL_SERVER_ERROR', 'unavailable', true],
  ] as const)('classifies %s for an item operation', async (code, category, stop) => {
    const sim = new MondaySimulator();
    sim.replyNext(
      Response.json(
        {
          errors: [
            { message: 'private', extensions: { code, error_data: { column_id: 'private' } } },
          ],
        },
        { headers: { 'x-request-id': 'request-9' } },
      ),
    );
    const error = await adapterOn(sim)
      .setColumns(conn, '711', { on: 'devItem', status: 'Done' }, 'op')
      .catch((reason: unknown) => reason);
    expect(stopsBoard(error)).toBe(stop);
    expect(error).toMatchObject({
      category,
      details: {
        errorCode: code === 'NewPrivateCode' ? 'unlisted' : code,
        providerRequestId: 'request-9',
      },
    });
    expect(JSON.stringify(error)).not.toMatch(/private/i);
  });
  it('reads thirty statuses whole, and pages only the items with more updates', async () => {
    const sim = new MondaySimulator();
    const port = adapterOn(sim);
    const ids = Array.from({ length: 30 }, (_, i) => String(601 + i));
    for (const id of ids) sim.addItem({ id, boardId: SIM.developmentBoard });
    expect((await port.itemStatuses(conn, ids)).size).toBe(30);
    for (let i = 0; i < 130; i += 1)
      sim.addUpdate('601', {
        creatorId: '77',
        text: String(i),
        at: new Date(T0.getTime() + (i + 1) * 1000),
      });
    sim.requests.length = 0;
    const read = await port.updatesSinceEach(conn, [
      { itemId: '601', at: T0 },
      { itemId: '602', at: T0 },
    ]);
    expect(read.get('601')?.map((update) => update.text)).toEqual(
      Array.from({ length: 130 }, (_, i) => String(i)),
    );
    expect(sim.requests.map((r) => r.variables['ids'])).toEqual([['601', '602'], ['601']]);
  });
  it('can inspect an uncertain create after expiry without reissuing it', async () => {
    const sim = new MondaySimulator();
    sim.now = () => T0;
    const port = adapterOn(sim);
    sim.addItem({ id: '711', boardId: SIM.developmentBoard });
    sim.loseNextResponse();
    await expect(
      port.createSubitem(
        conn,
        '711',
        { name: 'Submit', ownerId: '42', moduleItemId: '805', type: 'Bug' },
        'sub',
      ),
    ).rejects.toMatchObject({ category: 'unavailable' });
    sim.now = () => new Date(T0.getTime() + 31 * 60_000);
    expect(await port.subitemsOf(conn, '711', T0)).toHaveLength(1);
    expect(sim.requests.map((r) => r.operation)).toEqual([
      'RogoItemDetails',
      'RogoCreateSubitem',
      'RogoSubitems',
    ]);
  });
  it('answers a GraphQL error as refused, naming its code and never its message', async () => {
    const sim = new MondaySimulator();
    sim.replyNext(
      Response.json({
        errors: [
          {
            message: 'Item "Ada’s payroll export" not found',
            extensions: { code: 'ResourceNotFoundException' },
          },
        ],
      }),
    );
    const error = await adapterOn(sim)
      .me(conn)
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      category: 'refused',
      message: 'Monday refused the request (ResourceNotFoundException).',
    });
  });

  it('answers a reply it cannot read as invalid, and a refused token as refused', async () => {
    const sim = new MondaySimulator();
    sim.replyNext(
      Response.json({ data: { me: { name: 'no id' } } }),
      new Response('<html>', { status: 200 }),
      new Response('{}', { status: 401 }),
      new Response('{}', { status: 502 }),
    );
    const port = adapterOn(sim);
    await expect(port.me(conn)).rejects.toMatchObject({ category: 'invalid_reply' });
    await expect(port.me(conn)).rejects.toMatchObject({ category: 'invalid_reply' });
    await expect(port.me(conn)).rejects.toMatchObject({ category: 'refused' });
    await expect(port.me(conn)).rejects.toMatchObject({ category: 'unavailable' });
  });

  it('aborts the request when Monday does not answer in time', async () => {
    const sim = new MondaySimulator();
    sim.replyNext(never);
    await expect(adapterOn(sim, [], 5).me(conn)).rejects.toMatchObject({ category: 'timeout' });
    expect(sim.requests[0]?.aborted()).toBe(true);
  });

  it('refuses with no key, and a token sealed with another key, and says which connection', async () => {
    const refused: unknown[] = [];
    const keyless = new MondayTicketBoards({
      secrets: null,
      fetch: new MondaySimulator().fetch,
      refused: (fields) => refused.push(fields),
    });
    await expect(keyless.me(conn)).rejects.toMatchObject({ category: 'no_token' });
    const rekeyed = new MondayTicketBoards({
      secrets: new SecretBox('another connector key'),
      fetch: new MondaySimulator().fetch,
      refused: (fields) => refused.push(fields),
    });
    await expect(rekeyed.me(conn)).rejects.toMatchObject({ category: 'no_token' });
    expect(refused).toEqual([
      { connectionId: 'conn-1', category: 'no_token' },
      { connectionId: 'conn-1', category: 'no_token' },
    ]);
  });
});

it('reads an operation marker older than the newest hundred updates', async () => {
  const sim = new MondaySimulator();
  sim.addItem({ id: '501', boardId: SIM.ticketsBoard });
  sim.addUpdate('501', { creatorId: SIM.meId, text: 'Reason [rogo:first]', at: T0 });
  for (let i = 1; i <= 100; i += 1)
    sim.addUpdate('501', { creatorId: '1', text: 'Reply', at: new Date(T0.getTime() + i) });
  const updates = await adapterOn(sim).updatesSince(connOf(SIM.columns), '501', new Date(0));
  expect(updates).toHaveLength(101);
  expect(updates[0]?.marker).toBe('first');
});
