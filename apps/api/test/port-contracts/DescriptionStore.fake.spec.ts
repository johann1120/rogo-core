import { InMemoryDescriptionStore } from '../../src/product/core/ports/__fakes__/InMemoryDescriptionStore.js';
import { describeDescriptionStoreContract } from './DescriptionStore.contract.js';

describeDescriptionStoreContract('InMemoryDescriptionStore', () => new InMemoryDescriptionStore());
