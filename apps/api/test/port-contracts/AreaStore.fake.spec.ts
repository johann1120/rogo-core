import { describeAreaStoreContract } from './AreaStore.contract.js';
import { fakeProductStores } from './product-stores.fake.js';

describeAreaStoreContract('in memory', fakeProductStores);
