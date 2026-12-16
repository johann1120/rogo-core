// The next-actions subject contract against the ticket and ask subjects (_plans/next-actions.md 5.1).

import { describeSubjectContract } from './subject.contract.js';
import { askFixture, ticketFixture } from './ticket-fixture.js';

describeSubjectContract('ticket', ticketFixture);
describeSubjectContract('ask', askFixture);
