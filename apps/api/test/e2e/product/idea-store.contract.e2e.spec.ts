import { describeIdeaStoreContract } from '../../port-contracts/IdeaStore.contract.js';
import { postgresProductStores } from './product-stores.postgres.js';

describeIdeaStoreContract('PostgreSQL', postgresProductStores);
