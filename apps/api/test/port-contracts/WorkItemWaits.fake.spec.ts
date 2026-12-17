import { FakeWorkItemWaits } from '../../src/work-tracking/core/ports/__fakes__/FakeWorkItemWaits.js';
import { describeWorkItemWaits } from './WorkItemWaits.contract.js';

describeWorkItemWaits('fake wait facts', (state) => {
  const port = new FakeWorkItemWaits();
  port.rows.set('customer', new Map([['later', [{ workItemId: 'earlier', state }]]]));
  return Promise.resolve({ port, customerId: 'customer', earlier: 'earlier', later: 'later' });
});
