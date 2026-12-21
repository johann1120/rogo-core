import { expect, it } from 'vitest';
import { PrismaTicketBoardConnections } from '../../src/product/infrastructure/data/prisma/PrismaTicketBoardConnections.js';
import { productPrismaStub } from './product-stores.prisma-stub.js';
import {
  describeTicketBoardConnectionsContract,
  withoutToken,
} from './TicketBoardConnections.contract.js';

describeTicketBoardConnectionsContract('Prisma client stub', () => ({
  port: new PrismaTicketBoardConnections(productPrismaStub().db),
}));

it('keeps a legacy board inactive until reconnect and retains the original token and starting time', async () => {
  const { db } = productPrismaStub();
  const port = new PrismaTicketBoardConnections(db);
  const input = withoutToken();
  const saved = await port.connect({ ...input, tokenSealed: 'sealed' });
  const {
    ticketStatus,
    ticketDevelopment,
    ticketModules,
    devOwner,
    devModules,
    devStatus,
    devTickets,
    devType,
  } = input.columns;
  await db.$transaction(async (tx) =>
    tx.productTicketBoardConnection.update({
      where: { id: saved.id },
      data: {
        columns: {
          ticketStatus,
          ticketDevelopment,
          ticketModules,
          devOwner,
          devModules,
          devStatus,
          devTickets,
          devType,
          ticketType: 'type',
        },
        triageLabels: { untriaged: [], triaged: 'Triaged', duplicate: 'Duplicate' },
        newWorkGroupId: null,
        severityLabels: [],
      },
    }),
  );
  expect(await port.get(saved.id)).toMatchObject({ reconnectNeeded: true });
  expect(await port.enabled()).toEqual([]);
  expect(await port.connect({ ...input, triageFrom: new Date() })).toMatchObject({
    reconnectNeeded: false,
    id: saved.id,
    triageFrom: input.triageFrom,
    tokenSealed: 'sealed',
  });
});
