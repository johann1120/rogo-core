import { randomUUID } from 'node:crypto';

import { FakeWorkItemEdits } from '../../src/work-tracking/core/ports/__fakes__/FakeWorkItemEdits.js';
import { describeWorkItemEditsContract } from './WorkItemEdits.contract.js';

describeWorkItemEditsContract('fake', () => {
  const port = new FakeWorkItemEdits();
  return {
    port,
    workItem: (customerId) => {
      const id = randomUUID();
      const updatedAt = new Date().toISOString();
      port.items.set(id, {
        customerId,
        updatedAt,
        changes: { title: 'A request', description: 'What it needs.' },
        underDelivery: [],
      });
      return Promise.resolve({ id, updatedAt });
    },
    startDelivery: (_customerId, id) => {
      port.items.get(id)?.underDelivery.push('CR-1');
      return Promise.resolve();
    },
    read: (_customerId, id) => Promise.resolve(port.items.get(id)?.changes),
  };
});
