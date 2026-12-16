import { describeIdeaStoreContract } from './IdeaStore.contract.js';
import { fakeProductStores } from './product-stores.fake.js';

describeIdeaStoreContract('in memory', fakeProductStores);
