import { FakeRequestProgress } from '../../src/dispatch/core/ports/__fakes__/FakeRequestProgress.js';
import { describeRequestProgress } from './RequestProgress.contract.js';

describeRequestProgress('FakeRequestProgress', () => new FakeRequestProgress());
