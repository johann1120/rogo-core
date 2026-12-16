// The next-actions subject contract against the change request subject (_plans/next-actions.md 8.1).

import { changeRequestFixture } from './change-request-fixture.js';
import { describeSubjectContract } from './subject.contract.js';

describeSubjectContract('change request', changeRequestFixture);
