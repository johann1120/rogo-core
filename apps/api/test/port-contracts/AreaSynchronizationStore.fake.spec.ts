import { InMemoryAreaSynchronizationStore } from '../../src/product/core/ports/__fakes__/InMemoryAreaSynchronizationStore.js';
import { describeAreaSynchronizationStore } from './AreaSynchronizationStore.contract.js';

describeAreaSynchronizationStore('memory', () => new InMemoryAreaSynchronizationStore());
