import { FakeProductWorkPolicy } from '../../src/product/core/ports/__fakes__/FakeProductWorkPolicy.js';
import { describeProductWorkPolicy } from './ProductWorkPolicy.contract.js';

describeProductWorkPolicy('fake', () => new FakeProductWorkPolicy());
