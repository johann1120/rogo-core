import { describeFeatureStoreContract } from './FeatureStore.contract.js';
import { fakeProductStores } from './product-stores.fake.js';

describeFeatureStoreContract('in memory', fakeProductStores);
