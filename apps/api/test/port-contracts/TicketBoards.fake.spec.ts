import { FakeTicketBoards } from '../../src/product/core/ports/__fakes__/FakeTicketBoards.js';
import type { BoardAccess } from '../../src/product/core/ports/TicketBoards.port.js';
import { SIM } from './monday-simulator.js';
import { describeTicketBoardsContract } from './TicketBoards.contract.js';

const COLUMNS = SIM.columns;
describeTicketBoardsContract('fake', () => {
  const port = new FakeTicketBoards();
  port.meId = SIM.meId;
  port.boards = [
    { id: SIM.ticketsBoard, name: 'Tickets', groups: [], columns: [], users: [], items: [] },
    {
      id: SIM.developmentBoard,
      name: 'Development',
      groups: [{ id: 'new', name: 'New' }],
      users: [{ id: SIM.meId, name: 'Owner' }],
      items: [],
      columns: [
        {
          targetBoardIds: [],
          partnerColumnId: null,
          id: COLUMNS.devTickets,
          title: 'Tickets',
          type: 'board_relation',
          labels: [],
        },
        {
          targetBoardIds: [],
          partnerColumnId: null,
          id: COLUMNS.devType,
          title: 'Type',
          type: 'status',
          labels: ['Bug', 'Feature'],
        },
      ],
    },
  ];
  const conn: BoardAccess = {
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
    columns: COLUMNS,
    tokenSealed: 'sealed',
  };
  return {
    port,
    conn,
    token: SIM.token,
    meId: SIM.meId,
    seedTicket: (ticket) => {
      port.addTicket({
        id: ticket.id,
        parent: ticket.parentId
          ? { id: ticket.parentId, name: port.tickets.get(ticket.parentId)?.name ?? '' }
          : null,
        parentChecked: ticket.parentChecked ?? false,
        childCount: ticket.childCount ?? 0,
        createdAt: ticket.createdAt,
        ...(ticket.name !== undefined && { name: ticket.name }),
        ...(ticket.description !== undefined && { description: ticket.description }),
        ...(ticket.creatorId !== undefined && { creatorId: ticket.creatorId }),
        ...(ticket.email !== undefined && {
          reporter: [{ title: 'Reporter email', text: ticket.email }],
        }),
        ...(ticket.status !== undefined && { status: ticket.status }),
      });
      for (const attachment of ticket.attachments ?? []) port.addAttachment(ticket.id, attachment);
      if (ticket.updatedAt) port.ticketUpdatedAt.set(ticket.id, ticket.updatedAt);
    },
    seedDevItem: (item) => {
      port.addDevItem({
        id: item.id,
        parentId: item.parentId ?? null,
        ...(item.name !== undefined && { name: item.name }),
        ...(item.description !== undefined && { description: item.description }),
        ...(item.ticketIds !== undefined && { ticketIds: item.ticketIds }),
        ...(item.status !== undefined && { status: item.status }),
      });
    },
    seedUpdate: (itemId, update) => {
      port.addUpdate(itemId, update);
    },
    devItem: (id) => {
      const item = port.devItems.get(id);
      return item === undefined
        ? null
        : {
            ownerId: item.ownerId,
          };
    },
    loseNextResponse: () => {
      port.loseNextResponse();
    },
  };
});
