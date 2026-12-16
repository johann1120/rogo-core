// The next-actions subject contract against the intake, work item and approval subjects
// (_plans/next-actions.md 7.1–7.3). An approval's kinds are person-only: the contract's caller
// check proves a System cannot approve through `act`.

import { approvalFixture, intakeFixture, workItemFixture } from './phase7-fixtures.js';
import { describeSubjectContract } from './subject.contract.js';

describeSubjectContract('intake', intakeFixture);
describeSubjectContract('work item', workItemFixture);
describeSubjectContract('approval', approvalFixture);
