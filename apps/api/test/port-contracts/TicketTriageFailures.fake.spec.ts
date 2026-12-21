import { FakeTicketTriageFailures } from '../../src/product/core/ports/__fakes__/FakeTicketTriageFailures.js';
import { describeTicketTriageFailures } from './TicketTriageFailures.contract.js';

describeTicketTriageFailures('fake', () => new FakeTicketTriageFailures());
