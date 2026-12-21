import { InMemoryTicketBoardConnections } from '../../src/product/core/ports/__fakes__/InMemoryTicketBoardConnections.js';
import { describeTicketBoardConnectionsContract } from './TicketBoardConnections.contract.js';

describeTicketBoardConnectionsContract('in memory', () => ({
  port: new InMemoryTicketBoardConnections(),
}));
