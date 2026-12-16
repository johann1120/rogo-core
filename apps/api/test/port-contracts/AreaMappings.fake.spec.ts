import { InMemoryAreaMappings } from '../../src/product/core/ports/__fakes__/InMemoryAreaMappings.js';
import { InMemoryAreaStore } from '../../src/product/core/ports/__fakes__/InMemoryAreaStore.js';
import { ProductMemory } from '../../src/product/core/ports/__fakes__/ProductMemory.js';
import { describeAreaMappingsContract } from './AreaMappings.contract.js';

describeAreaMappingsContract('in memory', () => {
  const memory = new ProductMemory();
  return {
    mappings: new InMemoryAreaMappings(memory),
    areas: new InMemoryAreaStore(memory),
    failNextCommit() {
      memory.beforeCommit = () => {
        memory.beforeCommit = undefined;
        throw new Error('injected rollback');
      };
    },
  };
});
