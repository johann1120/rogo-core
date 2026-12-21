import type { TicketBoardConnection } from '../ports/TicketBoardConnections.port.js';
import { isLeafTicket, type Ticket } from '../ports/TicketBoards.port.js';

export function linkedWork(connection: TicketBoardConnection, ticket: Ticket) {
  const { triaged, duplicate } = connection.triageLabels;
  if (!isLeafTicket(ticket) || (ticket.status !== triaged && ticket.status !== duplicate))
    return [];
  return ticket.devItemIds.filter((id) => id !== connection.catchAllItemId);
}

export function ticketDone(
  connection: TicketBoardConnection,
  ticket: Ticket,
  statuses: ReadonlyMap<string, string | null>,
) {
  const work = linkedWork(connection, ticket);
  const done = connection.statusLabels.Done;
  return (
    Boolean(done) &&
    work.length > 0 &&
    work.every((id) => statuses.has(id) && statuses.get(id) === done)
  );
}
