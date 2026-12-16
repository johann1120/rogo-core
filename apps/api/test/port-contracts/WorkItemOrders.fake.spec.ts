import { randomUUID } from 'node:crypto';

import { FakeWorkItemOrders } from '../../src/work-tracking/core/ports/__fakes__/FakeWorkItemOrders.js';
import { describeWorkItemOrdersContract } from './WorkItemOrders.contract.js';

describeWorkItemOrdersContract('fake', () => {
  const port = new FakeWorkItemOrders();
  return {
    port,
    workItem: () => Promise.resolve(randomUUID()),
    edges: (customerId) =>
      Promise.resolve(
        port.edges
          .filter((e) => e.customerId === customerId)
          .map(({ later, earlier, note }) => ({ later, earlier, note })),
      ),
  };
});
