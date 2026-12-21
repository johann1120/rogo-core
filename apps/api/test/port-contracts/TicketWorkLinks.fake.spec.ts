import { FakeTicketWorkLinks } from '../../src/product/core/ports/__fakes__/FakeTicketWorkLinks.js';
import { describeTicketWorkLinks } from './TicketWorkLinks.contract.js';

describeTicketWorkLinks('fake', () => new FakeTicketWorkLinks());
