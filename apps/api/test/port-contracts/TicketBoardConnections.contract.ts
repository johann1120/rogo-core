import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type {
  TicketBoardColumns,
  TicketBoardConnections,
  TicketBoardConnectionWrite,
} from '../../src/product/core/ports/TicketBoardConnections.port.js';

const COLUMNS: TicketBoardColumns = {
  ticketParent: 'parent',
  ticketDetail: 'detail',
  ticketProduct: 'product',
  ticketSeverity: 'severity',
  devParent: 'parent',
  devDescription: 'description',
  devProduct: 'product',
  ticketStatus: 'status',
  ticketDevelopment: 'dev',
  ticketModules: 'mod',
  ticketType: 'type',
  devModules: 'mod',
  devTickets: 'board_relation_tickets',
  devOwner: 'people_owner',
  devType: 'status_type',
  devStatus: 'status',
};

export function withoutToken(): Omit<TicketBoardConnectionWrite, 'tokenSealed'> {
  return {
    customerId: randomUUID(),
    ticketsBoardId: '111',
    developmentBoardId: '222',
    columns: COLUMNS,
    newWorkGroupId: 'new',
    severityLabels: ['Major', 'Minor'],
    triageLabels: {
      done: 'Done',
      untriaged: ['Not Started'],
      triaged: 'Triaged',
      duplicate: 'Duplicate',
    },
    closedLabels: ['Done'],
    statusLabels: { Queued: 'Queued', Done: 'Done' },
    ticketTypeLabels: ['Bug'],
    devTypeLabels: ['Feature'],
    modules: [
      {
        itemId: '1',
        name: 'Portal',
        ownerId: '3',
        productItemId: '31',
        parentItemId: '2',
        description: 'Customer portal',
        used: true,
        builtByRogo: false,
        projectId: null,
        repositoryId: null,
      },
    ],
    catchAllItemId: '4',
    catchAllOwnerId: '5',
    mirrorWorkFrom: new Date('2026-12-20T12:00:00Z'),
    systemId: randomUUID(),
    triageFrom: new Date('2026-12-19T10:00:00.000Z'),
    enabled: true,
  };
}

function write(over: Partial<TicketBoardConnectionWrite> = {}): TicketBoardConnectionWrite {
  return { ...withoutToken(), tokenSealed: 'v1:sealed', ...over };
}

export function describeTicketBoardConnectionsContract(
  name: string,
  factory: () => { port: TicketBoardConnections },
): void {
  describe(`TicketBoardConnections contract — ${name}`, () => {
    it('keeps a connection and reads it back whole, by id and by customer', async () => {
      const { port } = factory();
      const input = write();
      const saved = await port.connect(input);
      expect(saved).toMatchObject({ ...input, provider: 'monday' });
      expect(saved.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(await port.get(saved.id)).toEqual(saved);
      expect(await port.ofCustomer(input.customerId)).toEqual([saved]);
      expect(await port.ofCustomer(randomUUID())).toEqual([]);
      expect(await port.get(randomUUID())).toBeNull();
    });

    it('connecting the same board pair again changes that connection and keeps its triageFrom', async () => {
      const { port } = factory();
      const input = write();
      const first = await port.connect(input);
      const again = await port.connect({
        ...input,
        developmentBoardId: '333',
        devTypeLabels: ['Bug'],
        triageFrom: new Date('2027-01-05T10:00:00.000Z'),
        enabled: false,
      });
      expect(again).toMatchObject({
        id: first.id,
        developmentBoardId: '333',
        devTypeLabels: ['Bug'],
        triageFrom: input.triageFrom,
        enabled: false,
        tokenSealed: 'v1:sealed',
      });
      expect(await port.ofCustomer(input.customerId)).toHaveLength(1);
    });

    it('keeps the stored token when a connect names none, and replaces it when it names one', async () => {
      const { port } = factory();
      const tokenless = withoutToken();
      expect((await port.connect(tokenless)).tokenSealed).toBeNull();
      expect((await port.connect({ ...tokenless, tokenSealed: 'v1:first' })).tokenSealed).toBe(
        'v1:first',
      );
      expect((await port.connect(tokenless)).tokenSealed).toBe('v1:first');
      expect((await port.connect({ ...tokenless, tokenSealed: 'v1:second' })).tokenSealed).toBe(
        'v1:second',
      );
    });

    it('two customers connecting the same board keep one connection each', async () => {
      const { port } = factory();
      const a = await port.connect(write());
      const b = await port.connect(write());
      expect(a.id).not.toBe(b.id);
    });

    it('lists only enabled connections for the sweep', async () => {
      const { port } = factory();
      const on = await port.connect(write());
      await port.connect(write({ enabled: false }));
      expect((await port.enabled()).map((connection) => connection.id)).toEqual([on.id]);
    });

    it('keeps an unmapped connection inactive until its map is stored', async () => {
      const { port } = factory();
      const input = write();
      const saved = await port.connect({
        ...input,
        modules: [],
        catchAllItemId: null,
        catchAllOwnerId: null,
      });
      expect(await port.enabled()).toEqual([]);
      const map = {
        modules: input.modules,
        catchAllItemId: input.catchAllItemId,
        catchAllOwnerId: input.catchAllOwnerId,
      };
      const mapped = await port.setMap(saved.id, map);
      expect(mapped).toMatchObject({ ...input, id: saved.id });
      expect(await port.enabled()).toEqual([mapped]);
      expect(await port.setMap(randomUUID(), map)).toBeNull();
    });
  });
}
