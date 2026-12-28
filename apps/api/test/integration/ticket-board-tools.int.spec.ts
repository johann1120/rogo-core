import { randomUUID } from 'node:crypto';
import { ticketBoardPreviewInputSchema, ticketBoardRunInputSchema } from '@rogo/api-schemas';
import { afterEach, expect, it, vi } from 'vitest';
import {
  callGuarded,
  type GuardWay,
  ToolErrorForModel,
  ToolRefusedError,
} from '../../src/agent-execution/core/conversations/tool-guard.js';
import { PeopleBook } from '../../src/agent-execution/core/domain/model-redaction.js';
import { getLogger } from '../../src/logger.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { getToolset } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { PRODUCT_TICKETS_ENABLED } from '../../src/platform/core/domain/settings/product-tickets.js';
import { registerTicketBoardAdmin } from '../../src/product/core/ports/TicketBoardAdmin.port.js';
import { TicketBoardAdminService } from '../../src/product/core/tickets/TicketBoardAdminService.js';
import { ticketTriageLeaseKey } from '../../src/product/core/tickets/triage-lease.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});

const TOKEN = 'monday-secret-token-eyJhbGciOiJIUzI1NiJ9';
const OPERATOR = 'auth0|operator';
const editor: GuardWay = { way: 'editor', client: 'claude_code' };
const conversation: GuardWay = {
  way: 'conversation',
  conversationId: randomUUID(),
  customerId: TEST_IDS.customerId,
  model: 'm',
};

function call(name: string, sub: string, args: Record<string, unknown> = {}, way = editor) {
  const toolset = getToolset('rogo-ops');
  const tool = toolset.tools.find((t) => t.name === name);
  if (tool === undefined) throw new Error(name);
  return callGuarded(toolset, tool, args, {
    way,
    callerOf: () => sub,
    book: new PeopleBook(sub),
  }) as Promise<Record<string, unknown>>;
}

async function refused(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ToolRefusedError || error instanceof ToolErrorForModel) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

const column = (
  id: string,
  type: string,
  labels: string[] = [],
  targetBoardIds: string[] = [],
  partnerColumnId: string | null = null,
) => ({
  id,
  title:
    new Map([
      ['modules', 'Modules'],
      ['product', 'Product'],
    ]).get(id) ?? id,
  type,
  labels,
  targetBoardIds,
  partnerColumnId,
});
const item = (id: string, name: string) => ({
  id,
  name,
  description: name,
  moduleItemIds: [],
  status: null,
});
async function app() {
  const people = new FakePeopleStore();
  await people.bootstrap([OPERATOR]);
  const reader = await people.create({
    name: 'Reader',
    identities: [{ provider: 'auth0', subject: 'auth0|reader' }],
  });
  await people.give(reader.id, 'engineer', { kind: 'customer', id: TEST_IDS.customerId });
  const h = buildTestApp(people);
  const common = [
    column('parent', 'checkbox'),
    column('product', 'board_relation', [], ['444']),
    column('modules', 'board_relation', [], ['333']),
  ];
  h.tickets.boards.boards = [
    {
      id: '111',
      name: 'Tickets',
      groups: [],
      users: [],
      items: [],
      columns: [
        ...common,
        column('detail', 'long_text'),
        column('severity', 'dropdown', ['Major', 'Minor']),
        column('status', 'status', ['Not Started', 'Triaged', 'Duplicate', 'Done']),
        column('dev', 'board_relation', [], ['222'], 'tickets'),
      ],
    },
    {
      id: '222',
      name: 'Development',
      groups: [{ id: 'new', name: 'New' }],
      users: [
        { id: '41', name: 'A' },
        { id: '42', name: 'B' },
      ],
      items: [item('11', 'Portal'), item('12', 'Other')],
      columns: [
        ...common,
        column('type', 'dropdown', ['Bug', 'Feature']),
        column('description', 'long_text'),
        column('status', 'status', ['Done', 'In progress', 'Queued']),
        column('owner', 'people'),
        column('tickets', 'board_relation', [], ['111'], 'dev'),
      ],
    },
    {
      id: '444',
      name: 'Product',
      users: [],
      groups: [],
      items: [item('31', 'Banker')],
      columns: [],
    },
    {
      id: '333',
      name: 'Modules',
      groups: [],
      users: [],
      items: [item('21', 'Portal'), item('22', 'Other')],
      columns: [],
    },
  ];
  const system = await h.systems.add({
    name: 'Rogo ops bots',
    auth0ClientId: 'ops-client',
    customerId: null,
    proposesForCustomerId: TEST_IDS.customerId,
    createdBy: null,
  });
  return { h, system };
}

const columns = {
  ticketParent: 'parent',
  ticketDetail: 'detail',
  ticketProduct: 'product',
  ticketSeverity: 'severity',
  devParent: 'parent',
  devDescription: 'description',
  devProduct: 'product',
  ticketStatus: 'status',
  ticketDevelopment: 'dev',
  ticketModules: 'modules',

  devModules: 'modules',
  devTickets: 'tickets',
  devStatus: 'status',
  devOwner: 'owner',
  devType: 'type',
};
const portal = {
  itemId: '21',
  used: true,
  builtByRogo: true,
  projectId: TEST_IDS.projectId,
  repositoryId: TEST_IDS.repositoryId,
  ownerId: '41',
  productItemId: '31',
  parentItemId: '11',
};
function mapping(connectionId: unknown) {
  return { connectionId, modules: [portal], catchAllItemId: '12' };
}
function connectArgs(systemId: string, over: Record<string, unknown> = {}) {
  return {
    customerId: TEST_IDS.customerId,
    ticketsBoardId: '111',
    developmentBoardId: '222',
    ...(over['token'] === null ? {} : { token: TOKEN }),
    systemId,
    columns,
    newWorkGroupId: 'new',
    triageLabels: {
      done: 'Done',
      untriaged: ['Not Started'],
      triaged: 'Triaged',
      duplicate: 'Duplicate',
    },
    closedLabels: ['Done'],
    statusLabels: { Queued: 'Queued', Done: 'Done', Building: 'In progress' },
    ...Object.fromEntries(Object.entries(over).filter(([, value]) => value !== null)),
  };
}

function everythingWritten(h: TestHarness, logged: unknown[][]): string {
  return JSON.stringify({
    logged,
    audit: h.audit.events,
    signals: h.signalOutbox.rows,
    approvals: h.approvals.all(),
  });
}

it('an operator connects a board pair, shows it and maps its modules; the token is sealed and never returned, logged or audited', async () => {
  const { h, system } = await app();
  const logged: unknown[][] = [];
  for (const level of ['debug', 'info', 'warn', 'error'] as const)
    vi.spyOn(getLogger(), level).mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });

  const connected = await call('ticket_board_connect', OPERATOR, connectArgs(system.id));
  expect(connected).toMatchObject({
    customerId: TEST_IDS.customerId,
    ticketsBoardId: '111',
    developmentBoardId: '222',
    severityLabels: ['Major', 'Minor'],
    newWorkGroupId: 'new',
    ticketTypeLabels: [],
    devTypeLabels: ['Bug', 'Feature'],
    systemId: system.id,
    enabled: true,
    hasToken: true,
    columns: expect.objectContaining(columns),
  });
  const [stored] = await h.tickets.connections.ofCustomer(TEST_IDS.customerId);
  expect(stored?.tokenSealed).not.toContain(TOKEN);
  expect(h.tickets.secrets.open(stored?.tokenSealed ?? '')).toBe(TOKEN);

  const shown = await call('ticket_board_show', OPERATOR, { customerId: TEST_IDS.customerId });
  expect(shown['connections']).toEqual([{ ...connected, failedTickets: [] }]);
  await h.tickets.failures.save({
    connectionId: String(connected['id']),
    ticketId: '501',
    attempts: 3,
    lastFailure: 'judge_failed',
    firstFailedAt: new Date('2026-12-21T10:00:00Z'),
    lastFailedAt: new Date('2026-12-21T10:10:00Z'),
    givenUpAt: new Date('2026-12-21T10:10:00Z'),
    labelWritten: false,
  });
  const failing = await call('ticket_board_show', OPERATOR, { customerId: TEST_IDS.customerId });
  expect(failing['connections']).toEqual([
    {
      ...connected,
      failedTickets: [
        {
          ticketId: '501',
          attempts: 3,
          lastFailure: 'judge_failed',
          firstFailedAt: '2026-12-21T10:00:00.000Z',
          lastFailedAt: '2026-12-21T10:10:00.000Z',
          givenUpAt: '2026-12-21T10:10:00.000Z',
          labelWritten: false,
        },
      ],
    },
  ]);

  const raw = await call('ticket_board_discover', OPERATOR, {
    token: TOKEN,
    ticketsBoardId: '111',
    developmentBoardId: '222',
  });
  const discovered = await call('ticket_board_discover', OPERATOR, {
    connectionId: connected['id'],
  });
  expect(discovered).toEqual(raw);
  const args = mapping(connected['id']);
  await call('ticket_board_map', OPERATOR, args);
  const changed = await call('ticket_board_map', OPERATOR, {
    ...args,
    catchAllOwnerId: '41',
    modules: [
      { ...portal, ownerId: '42' },
      { itemId: '22', used: false },
    ],
  });
  expect(changed).toMatchObject({
    catchAllOwnerId: '41',
    modules: [expect.objectContaining({ ownerId: '42' }), expect.objectContaining({ used: false })],
  });
  const answered = JSON.stringify([connected, shown, raw, discovered, changed]);
  expect(answered).not.toContain(TOKEN);
  expect(answered).not.toContain(stored?.tokenSealed);
  const written = everythingWritten(h, logged);
  expect(written).not.toContain(TOKEN);
  expect(written).not.toContain(stored?.tokenSealed);
  expect(logged.length).toBeGreaterThan(0);
  expect(h.approvals.all()).toEqual([]);
});

it('connecting again keeps triageFrom, the Rogo columns and, with no token named, the stored token', async () => {
  const { h, system } = await app();
  const first = await call('ticket_board_connect', OPERATOR, connectArgs(system.id));
  const tokenless = connectArgs(system.id, { enabled: false, token: null });
  const again = await call('ticket_board_connect', OPERATOR, tokenless);
  expect(again).toMatchObject({
    id: first['id'],
    triageFrom: first['triageFrom'],
    enabled: false,
    hasToken: true,

    columns: first['columns'],
  });
  const [stored] = await h.tickets.connections.ofCustomer(TEST_IDS.customerId);
  expect(h.tickets.secrets.open(stored?.tokenSealed ?? '')).toBe(TOKEN);
});

it('refuses the ticket board tools to a person without rogo.admin and in a conversation', async () => {
  const { system } = await app();
  const args = connectArgs(system.id);
  expect(await refused(call('ticket_board_connect', 'auth0|reader', args))).toBe('FORBIDDEN');
  expect(
    await refused(call('ticket_board_show', 'auth0|reader', { customerId: TEST_IDS.customerId })),
  ).toBe('FORBIDDEN');
  expect(
    await refused(call('ticket_board_discover', 'auth0|reader', { connectionId: randomUUID() })),
  ).toBe('FORBIDDEN');
  expect(await refused(call('ticket_board_connect', OPERATOR, args, conversation))).toBe(
    'FORBIDDEN',
  );
});

it('refuses a connection that reaches outside the customer, and stores nothing', async () => {
  const { h } = await app();
  const other = await h.systems.add({
    name: 'Another customer’s bots',
    auth0ClientId: 'other-client',
    customerId: null,
    proposesForCustomerId: randomUUID(),
    createdBy: null,
  });
  expect(await refused(call('ticket_board_connect', OPERATOR, connectArgs(other.id)))).toBe(
    'OUTSIDE_CUSTOMER',
  );
  expect(await refused(call('ticket_board_connect', OPERATOR, connectArgs(randomUUID())))).toBe(
    'OUTSIDE_CUSTOMER',
  );
  expect(await h.tickets.connections.ofCustomer(TEST_IDS.customerId)).toEqual([]);
});

it('refuses a board the token does not reach, a column the board does not have, and a first connect with no token', async () => {
  const { system } = await app();
  expect(
    await refused(
      call('ticket_board_connect', OPERATOR, connectArgs(system.id, { developmentBoardId: '999' })),
    ),
  ).toBe('BOARD_NOT_FOUND');
  expect(
    await refused(
      call(
        'ticket_board_connect',
        OPERATOR,
        connectArgs(system.id, { columns: { ...columns, devTickets: 'owner' } }),
      ),
    ),
  ).toBe('COLUMN_NOT_FOUND');
  const tokenless = connectArgs(system.id, { token: null });
  expect(await refused(call('ticket_board_connect', OPERATOR, tokenless))).toBe('NO_TOKEN');
  expect(
    await refused(call('ticket_board_discover', OPERATOR, { connectionId: randomUUID() })),
  ).toBe('NOT_FOUND');
});

it('says so when no connector key is set: a connection cannot store a token', async () => {
  const { h, system } = await app();
  registerTicketBoardAdmin(
    new TicketBoardAdminService({
      connections: h.tickets.connections,
      boards: h.tickets.boards,
      secrets: null,
      scope: { directory: h.orgDirectory, work: h.tickets.work },
      failures: h.tickets.failures,
    }),
  );
  expect(await refused(call('ticket_board_connect', OPERATOR, connectArgs(system.id)))).toBe(
    'NO_SECRET_KEY',
  );
  expect(await h.tickets.connections.ofCustomer(TEST_IDS.customerId)).toEqual([]);
});

it('validates labels and both ends of the link before storing', async () => {
  const { h, system } = await app();
  for (const over of [{ closedLabels: ['Unknown'] }, { statusLabels: { Building: 'Missing' } }])
    expect(
      await refused(call('ticket_board_connect', OPERATOR, connectArgs(system.id, over))),
    ).toBe('LABEL_NOT_FOUND');
  const board = h.tickets.boards.boards[0];
  if (!board) throw new Error('Missing board');
  for (const change of [{ targetBoardIds: ['333'] }, { partnerColumnId: 'other' }]) {
    h.tickets.boards.boards[0] = {
      ...board,
      columns: board.columns.map((c) => (c.id === 'dev' ? { ...c, ...change } : c)),
    };
    expect(await refused(call('ticket_board_connect', OPERATOR, connectArgs(system.id)))).toBe(
      'INVALID_LINK',
    );
  }
  expect(await h.tickets.connections.ofCustomer(TEST_IDS.customerId)).toEqual([]);
});
it('checks map scope, membership, parent and unique projects', async () => {
  const { system } = await app();
  const connected = await call('ticket_board_connect', OPERATOR, connectArgs(system.id));
  const args = mapping(connected['id']);
  expect(await refused(call('ticket_board_map', 'auth0|reader', args))).toBe('FORBIDDEN');
  for (const [change, code] of [
    [{ itemId: '99' }, 'ITEM_NOT_FOUND'],
    [{ productItemId: '99' }, 'ITEM_NOT_FOUND'],
    [{ parentItemId: '99' }, 'ITEM_NOT_FOUND'],
    [{ ownerId: '99' }, 'OWNER_NOT_FOUND'],
    [{ repositoryId: randomUUID() }, 'OUTSIDE_CUSTOMER'],
    [{ projectId: randomUUID() }, 'OUTSIDE_CUSTOMER'],
  ] as const)
    expect(
      await refused(
        call('ticket_board_map', OPERATOR, { ...args, modules: [{ ...portal, ...change }] }),
      ),
    ).toBe(code);
  expect(await refused(call('ticket_board_map', OPERATOR, { ...args, catchAllItemId: '99' }))).toBe(
    'ITEM_NOT_FOUND',
  );
  expect(
    await refused(call('ticket_board_map', OPERATOR, { ...args, catchAllOwnerId: '99' })),
  ).toBe('OWNER_NOT_FOUND');
  expect(
    await refused(
      call('ticket_board_map', OPERATOR, {
        ...args,
        modules: [portal, { ...portal, itemId: '22' }],
      }),
    ),
  ).toBe('INVALID_MAP');
  const blind = { itemId: '21', used: true, ownerId: '41', productItemId: '31', description: ' ' };
  expect(await refused(call('ticket_board_map', OPERATOR, { ...args, modules: [blind] }))).toBe(
    'INVALID_MAP',
  );
});

it('refuses preview and run to a reader and outside the editor', async () => {
  await app();
  const connectionId = randomUUID();
  const ticket = { connectionId, ticketId: '501' };
  const preview = { connectionId, previewId: randomUUID() };
  for (const [name, args] of [
    ['ticket_board_preview', ticket],
    ['ticket_board_run', preview],
  ] as const) {
    expect(await refused(call(name, 'auth0|reader', args))).toBe('FORBIDDEN');
    expect(await refused(call(name, OPERATOR, args, conversation))).toBe('FORBIDDEN');
  }
});

it('accepts exactly one run target and only a numeric ticket ID for preview', () => {
  const connectionId = randomUUID();
  const previewId = randomUUID();
  const workItemId = randomUUID();
  expect(ticketBoardRunInputSchema.safeParse({ connectionId }).success).toBe(false);
  expect(ticketBoardRunInputSchema.safeParse({ connectionId, previewId, workItemId }).success).toBe(
    false,
  );
  expect(ticketBoardRunInputSchema.safeParse({ connectionId, workItemId }).success).toBe(true);
  expect(
    ticketBoardRunInputSchema.safeParse({ connectionId, previewId, ticketId: '501' }).success,
  ).toBe(false);
  expect(ticketBoardPreviewInputSchema.safeParse({ connectionId, ticketId: 'wrong' }).success).toBe(
    false,
  );
});

it('previews one old ticket with the sweep off and only runs after the pass releases its lease', async () => {
  const { h, system } = await app();
  expect(await h.settings.get(PRODUCT_TICKETS_ENABLED)).toBe(false);
  const connected = await call('ticket_board_connect', OPERATOR, connectArgs(system.id));
  const connectionId = String(connected['id']);
  await call('ticket_board_map', OPERATOR, mapping(connectionId));
  const { boards, leases, judge, triage } = h.tickets;
  boards.addTicket({ id: '501', createdAt: new Date(0) });
  boards.addDevItem({ id: '11', moduleItemIds: ['21'] });
  boards.addDevItem({ id: '12' });
  judge.answerFor('501', { unsorted: 'No matching module' });
  const preview = await call('ticket_board_preview', OPERATOR, { connectionId, ticketId: '501' });
  expect(preview).toMatchObject({
    previewId: expect.any(String),
    outcome: 'unsorted',
    lines: expect.any(Array),
  });
  expect(await triage.get(connectionId, '501')).toBeNull();
  expect(boards.tickets.get('501')?.status).toBeNull();
  const key = ticketTriageLeaseKey(connectionId);
  expect(await leases.acquire(key, 'sweep', 60_000)).toBe(true);
  const args = { connectionId, previewId: preview['previewId'] };
  expect(await refused(call('ticket_board_run', OPERATOR, args))).toBe('PASS_BUSY');
  expect(boards.tickets.get('501')?.status).toBeNull();
  await leases.release(key, 'sweep');
  expect(await call('ticket_board_run', OPERATOR, args)).toMatchObject({ outcome: 'unsorted' });
  expect(boards.tickets.get('501')).toMatchObject({ status: 'Triaged', devItemIds: ['12'] });
  expect(judge.questions).toHaveLength(1);
});

it('requires a real group, existing Parent boxes and distinct start and done labels', async () => {
  const { system } = await app();
  for (const [over, code] of [
    [{ newWorkGroupId: 'unknown' }, 'GROUP_NOT_FOUND'],
    [{ columns: { ...columns, ticketParent: 'missing' } }, 'COLUMN_NOT_FOUND'],
    [{ columns: { ...columns, devParent: 'missing' } }, 'COLUMN_NOT_FOUND'],
    [{ statusLabels: { Done: 'Done' } }, 'LABEL_NOT_FOUND'],
    [{ statusLabels: { Queued: 'Queued' } }, 'LABEL_NOT_FOUND'],
    [{ statusLabels: { Queued: 'Done', Done: 'Done' } }, 'LABEL_NOT_FOUND'],
  ] as const)
    expect(
      await refused(call('ticket_board_connect', OPERATOR, connectArgs(system.id, over))),
    ).toBe(code);
});
it('connects and mirrors work when the Tickets board has no Parent column', async () => {
  const { system } = await app();
  const withoutParent = { ...columns, ticketParent: undefined };
  const connected = await call(
    'ticket_board_connect',
    OPERATOR,
    connectArgs(system.id, { columns: withoutParent, mirrorWork: true }),
  );
  expect(connected['columns']).toEqual(withoutParent);
  expect(connected['mirrorWorkFrom']).toEqual(expect.any(String));
});
it('maps an owned module with Product and no parent', async () => {
  const { system } = await app();
  const connected = await call('ticket_board_connect', OPERATOR, connectArgs(system.id));
  const mapped = await call('ticket_board_map', OPERATOR, {
    ...mapping(connected['id']),
    modules: [{ itemId: '21', ownerId: '41', productItemId: '31', used: true }],
  });
  expect(mapped).toMatchObject({
    active: true,
    modules: [{ parentItemId: null, productItemId: '31' }],
  });
});

it('recovers exhausted Back and QR tickets by explicit preview without duplicating proposals or resetting unrelated work', async () => {
  const { h, system } = await app();
  const connected = await call('ticket_board_connect', OPERATOR, connectArgs(system.id));
  const connectionId = String(connected['id']);
  await call('ticket_board_map', OPERATOR, mapping(connectionId));
  const { boards, failures, links, judge } = h.tickets;
  const givenUpAt = new Date('2026-12-27T10:00:00Z');
  const exhausted = {
    connectionId,
    attempts: 3,
    lastFailure: 'evidence_budget',
    firstFailedAt: givenUpAt,
    lastFailedAt: givenUpAt,
    givenUpAt,
    labelWritten: false,
  };
  const unrelated = { ...exhausted, ticketId: '9001' };
  await failures.save(unrelated);
  const tickets = [
    ['13875738020', 'Back must remove the last answer'],
    ['13875759165', 'QR must preserve the previous screen'],
  ] as const;
  for (const [ticketId, name] of tickets) {
    boards.addTicket({ id: ticketId, name, status: 'Not Started', createdAt: new Date(0) });
    await failures.save({ ...exhausted, ticketId });
  }
  expect(await failures.list(connectionId)).toHaveLength(3);
  expect(await links.open(connectionId)).toHaveLength(0);
  expect(h.proposals.proposals.size).toBe(0);
  expect(await h.workItems.listSources(TEST_IDS.customerId, EVERYONE)).toHaveLength(0);
  for (const [ticketId, name] of tickets) {
    expect(boards.tickets.get(ticketId)).toMatchObject({ status: 'Not Started', devItemIds: [] });
    const verdict = {
      placements: [
        {
          module: 'Portal',
          title: name,
          codeChange: true,
          type: 'Bug',
          kind: 'bug',
          whatNeedsDoing: name,
        },
      ],
      enrichment: { summary: name, likelyCode: ['Portal'], duplicates: [] },
    };
    judge.answerFor(ticketId, verdict, verdict);
    const preview = () => call('ticket_board_preview', OPERATOR, { connectionId, ticketId });
    const before = boards.devItems.size;
    const stale = await preview();
    boards.addTicket({
      id: ticketId,
      name,
      status: 'Not Started',
      createdAt: new Date(0),
      description: 'Reporter supplied more detail.',
    });
    expect(
      await refused(
        call('ticket_board_run', OPERATOR, { connectionId, previewId: stale['previewId'] }),
      ),
    ).toBe('PREVIEW_STALE');
    const plan = await preview();
    expect(boards.devItems.size).toBe(before);
    const runArgs = { connectionId, previewId: plan['previewId'] };
    expect(await call('ticket_board_run', OPERATOR, runArgs)).toMatchObject({ outcome: 'triaged' });
    const [devId] = boards.tickets.get(ticketId)?.devItemIds ?? [];
    if (!devId) throw new Error('Missing Development item');
    expect(boards.tickets.get(ticketId)).toMatchObject({
      status: 'Triaged',
      moduleItemIds: ['21'],
      devItemIds: [devId],
    });
    expect(boards.devItems.get(devId)).toMatchObject({
      status: 'Queued',
      moduleItemIds: ['21'],
      ticketIds: [ticketId],
    });
    const created = await links.open(connectionId);
    expect(created.filter((row) => row.ticketId === ticketId)).toMatchObject([
      { devItemId: devId, proposalId: expect.any(String), decision: 'pending' },
    ]);
    expect(await refused(call('ticket_board_run', OPERATOR, runArgs))).toBe('PREVIEW_STALE');
    expect(boards.devItems.size).toBe(before + 1);
  }
  expect(h.proposals.proposals.size).toBe(2);
  expect(await failures.list(connectionId)).toEqual([unrelated]);
  expect(await h.workItems.listSources(TEST_IDS.customerId, EVERYONE)).toHaveLength(0);
});
