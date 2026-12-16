import { ServiceInFlightItems } from '../../src/dispatch/core/in-flight/ServiceInFlightItems.js';
import { InMemoryInFlightItems } from '../../src/dispatch/core/ports/__fakes__/InMemoryInFlightItems.js';
import { describeInFlightItemsContract } from './InFlightItems.contract.js';

describeInFlightItemsContract('fake', () => {
  const port = new InMemoryInFlightItems();
  return { port, seed: port.set.bind(port) };
});
describeInFlightItemsContract('cached service adapter', () => {
  const source = new InMemoryInFlightItems();
  return {
    port: new ServiceInFlightItems({ items: source.of.bind(source) }),
    seed: source.set.bind(source),
  };
});
