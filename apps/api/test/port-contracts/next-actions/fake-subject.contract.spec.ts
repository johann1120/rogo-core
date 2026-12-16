// The next-actions subject contract against the toy subject — part of `pnpm check`: the core's
// own proof that the contract holds for a subject built as a real one is.

import { jobFixture } from './fake-subject.js';
import { describeSubjectContract } from './subject.contract.js';

describeSubjectContract('fake job subject', jobFixture);
