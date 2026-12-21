import { FakeTicketPreviews } from '../../src/product/core/ports/__fakes__/FakeTicketPreviews.js';
import { describeTicketPreviews } from './TicketPreviews.contract.js';

describeTicketPreviews('fake', () => new FakeTicketPreviews());
