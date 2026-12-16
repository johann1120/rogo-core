import { describeAreaStoreContract } from '../../port-contracts/AreaStore.contract.js';
import { describeFeatureStoreContract } from '../../port-contracts/FeatureStore.contract.js';
import { postgresProductStores } from './product-stores.postgres.js';

describeFeatureStoreContract('PostgreSQL', postgresProductStores);

describeAreaStoreContract('PostgreSQL', postgresProductStores);
