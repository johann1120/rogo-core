import { FakeRequestHolds } from '../../src/product/core/ports/__fakes__/FakeRequestHolds.js';
import { describeRequestHolds } from './RequestHolds.contract.js';

describeRequestHolds('fake', () => new FakeRequestHolds());
