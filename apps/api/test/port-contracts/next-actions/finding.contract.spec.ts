// The next-actions subject contract against the Dispatcher's subjects (_plans/next-actions.md 6.2):
// its findings, its Next to run and a paused change request.

import { findingFixture, nextToRunFixture, pauseFixture } from './finding-fixture.js';
import { describeSubjectContract } from './subject.contract.js';

describeSubjectContract('finding', findingFixture);
describeSubjectContract('next to run', nextToRunFixture);
describeSubjectContract('pause', pauseFixture);
