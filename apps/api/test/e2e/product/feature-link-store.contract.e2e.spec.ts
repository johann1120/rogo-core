import {
  describeFeatureLinkStoreContract,
  describeProductAreaLinkStoreContract,
} from '../../port-contracts/FeatureLinkStore.contract.js';
import { postgresProductStores } from './product-stores.postgres.js';

describeFeatureLinkStoreContract('PostgreSQL', postgresProductStores);

describeProductAreaLinkStoreContract('PostgreSQL', postgresProductStores);
