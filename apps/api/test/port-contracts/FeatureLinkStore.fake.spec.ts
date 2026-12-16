import {
  describeFeatureLinkStoreContract,
  describeProductAreaLinkStoreContract,
} from './FeatureLinkStore.contract.js';
import { fakeProductStores } from './product-stores.fake.js';

describeFeatureLinkStoreContract('in memory', fakeProductStores);

describeProductAreaLinkStoreContract('in memory', fakeProductStores);
