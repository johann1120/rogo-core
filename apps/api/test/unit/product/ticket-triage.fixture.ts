import { randomUUID } from 'node:crypto';
import { FakeTicketBoards } from '../../../src/product/core/ports/__fakes__/FakeTicketBoards.js';
import { FakeTicketTriageFailures } from '../../../src/product/core/ports/__fakes__/FakeTicketTriageFailures.js';
import { FakeTicketTriageJudge } from '../../../src/product/core/ports/__fakes__/FakeTicketTriageJudge.js';
import { FakeTicketTriageStore } from '../../../src/product/core/ports/__fakes__/FakeTicketTriageStore.js';
import { FakeTicketWork } from '../../../src/product/core/ports/__fakes__/FakeTicketWork.js';
import { FakeTicketWorkLinks } from '../../../src/product/core/ports/__fakes__/FakeTicketWorkLinks.js';
import { InMemoryTicketBoardConnections } from '../../../src/product/core/ports/__fakes__/InMemoryTicketBoardConnections.js';
import type { TicketBoardConnection } from '../../../src/product/core/ports/TicketBoardConnections.port.js';
import { TicketStatusMirror } from '../../../src/product/core/tickets/TicketStatusMirror.js';
import {
  type TicketTriageLogEntry,
  TicketTriageService,
} from '../../../src/product/core/tickets/TicketTriageService.js';
import { FakeOrgDirectory } from '../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { FakeSweepCursors } from '../../../src/shared/core/ports/__fakes__/FakeSweepCursors.js';

export const TRIAGE_FROM = new Date('2026-12-19T08:00:00.000Z');
export const ME = '900';
export const REPORTER = '77';

export const ENRICHMENT = {
  summary: 'Exporting more than a year of statements ends in an error page.',
  likelyCode: ['statements.export Statement export'],
  duplicates: [],
};

export function validNew(over: Record<string, unknown> = {}) {
  return {
    placements: [
      {
        module: 'Portal',
        codeChange: true,
        title: 'Export fails past twelve months',
        type: 'Bug',
        kind: 'bug',
        whatNeedsDoing: 'Page the export.',
      },
    ],
    enrichment: ENRICHMENT,
    ...over,
  };
}

export async function triageHarness(
  options: {
    reminderDays?: number;
    maxJudged?: number;
    failedLabel?: string;
    waitAfterEditMinutes?: number;
  } = {},
) {
  const ids = {
    client: randomUUID(),
    customer: randomUUID(),
    product: randomUUID(),
    project: randomUUID(),
    repository: randomUUID(),
    otherCustomer: randomUUID(),
    otherProduct: randomUUID(),
    otherProject: randomUUID(),
    system: randomUUID(),
  };
  const clock = { at: new Date('2026-12-19T10:00:00.000Z') };
  const now = () => {
    clock.at = new Date(clock.at.getTime() + 1000);
    return clock.at;
  };
  const directory = new FakeOrgDirectory({
    clients: [{ id: ids.client, name: 'Client' }],
    customers: [
      { id: ids.customer, clientId: ids.client, name: 'Nexus' },
      { id: ids.otherCustomer, clientId: ids.client, name: 'Other' },
    ],
    products: [
      {
        id: ids.product,
        customerId: ids.customer,
        name: 'Portal',
        projects: [{ id: ids.project, productId: ids.product, name: 'Portal' }],
      },
      {
        id: ids.otherProduct,
        customerId: ids.otherCustomer,
        name: 'Theirs',
        projects: [{ id: ids.otherProject, productId: ids.otherProduct, name: 'Theirs' }],
      },
    ],
    repositories: [
      { id: ids.repository, projectId: ids.project, name: 'portal', defaultBranch: 'main' },
    ],
  });
  const work = new FakeTicketWork();
  work.proposers.set(ids.system, {
    id: ids.system,
    active: true,
    proposalsCustomerId: ids.customer,
  });
  const boards = new FakeTicketBoards();
  boards.meId = ME;
  boards.now = now;
  const connections = new InMemoryTicketBoardConnections();
  const store = new FakeTicketTriageStore(now);
  const failures = new FakeTicketTriageFailures();
  const judge = new FakeTicketTriageJudge();
  const logged: TicketTriageLogEntry[] = [];
  const connection: TicketBoardConnection = await connections.connect({
    customerId: ids.customer,
    ticketsBoardId: '111',
    developmentBoardId: '222',
    columns: {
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
      ticketType: 'type',
      devModules: 'modules',

      devTickets: 'tickets',
      devOwner: 'owner',
      devType: 'type',

      devStatus: 'status',
    },
    newWorkGroupId: 'new',
    severityLabels: ['Major', 'Minor'],
    triageLabels: {
      done: 'Done',
      untriaged: ['Not Started'],
      triaged: 'Triaged',
      duplicate: 'Duplicate',
      ...(options.failedLabel !== undefined && { failed: options.failedLabel }),
    },
    statusLabels: {
      Queued: 'Queued',
      Building: 'Building',
      Designing: 'Designing',
      'In review': 'In review',
      'Waiting on someone': 'Waiting on someone',
      Done: 'Done',
    },
    closedLabels: ['Done'],
    ticketTypeLabels: ['Bug', 'Feature'],
    devTypeLabels: ['Bug', 'Feature'],
    modules: [
      {
        itemId: '33',
        name: 'Portal',
        description: 'The customer portal',
        used: true,
        ownerId: '41',
        builtByRogo: true,
        productItemId: '31',
        parentItemId: '11',
        projectId: ids.project,
        repositoryId: ids.repository,
      },
    ],
    catchAllItemId: '999',
    catchAllOwnerId: null,
    mirrorWorkFrom: null,

    tokenSealed: 'v1:sealed',
    systemId: ids.system,
    triageFrom: TRIAGE_FROM,
    enabled: true,
  });
  boards.boards = [
    {
      id: connection.developmentBoardId,
      name: 'Development',
      columns: [],
      groups: [{ id: 'new', name: 'New' }],
      users: [],
      items: [{ id: '11', name: 'Portal', description: '', moduleItemIds: ['33'], status: null }],
    },
  ];
  const settings = {
    summaryMaxLength: 80,
    max: 10,
    reminderDays: options.reminderDays ?? 3,
    maxAttempts: 3,
    waitAfterEditMinutes: options.waitAfterEditMinutes ?? 0,
  };
  const links = new FakeTicketWorkLinks();
  const scope = { directory, work };
  const maxNewItemsPerDay = () => Promise.resolve(settings.max);
  const cursors = new FakeSweepCursors();
  const reports: string[] = [];
  const mirror = new TicketStatusMirror({
    connections,
    boards,
    links,
    work,
    scope,
    now,
    cursors,
    maxNewItemsPerDay,
    report: (_connection, _id, reason) => {
      reports.push(reason);
    },
  });
  const service = new TicketTriageService({
    links,
    maxNewItemsPerDay,
    connections,
    boards,
    store,
    failures,
    judge,
    work,
    mirror,
    scope: { directory, work },
    summaryMaxLength: () => Promise.resolve(settings.summaryMaxLength),
    reminderDays: () => Promise.resolve(settings.reminderDays),
    maxAttempts: () => Promise.resolve(settings.maxAttempts),
    waitAfterEditMinutes: () => Promise.resolve(settings.waitAfterEditMinutes),
    log: (entry) => {
      logged.push(entry);
    },
    now,
    ...(options.maxJudged !== undefined && { maxJudged: options.maxJudged }),
  });
  return {
    ids,
    clock,
    boards,
    connections,
    store,
    failures,
    judge,
    work,
    mirror,
    logged,
    connection,
    service,
    cursors,
    reports,
    links,
    scope,
    settings,
    pass: (signal: AbortSignal = new AbortController().signal) =>
      service.pass(connection.id, signal),
    advance(ms: number) {
      clock.at = new Date(clock.at.getTime() + ms);
    },
    callsOf: (method: string) => boards.calls.filter((call) => call.method === method),
  };
}
