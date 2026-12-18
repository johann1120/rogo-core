import { FakeWorkStatus } from '../../src/work-tracking/core/ports/__fakes__/FakeWorkStatus.js';
import { describeWorkStatusContract } from './WorkStatus.contract.js';

const NOW = new Date('2026-09-30T12:00:00.000Z');
const CUSTOMER = '11111111-1111-4111-8111-111111111111';

describeWorkStatusContract('FakeWorkStatus', () => {
  const fake = new FakeWorkStatus(() => NOW);
  return Promise.resolve({
    port: fake,
    customerId: CUSTOMER,
    now: NOW,
    item: (input) => Promise.resolve(fake.addItem(CUSTOMER, input)),
    changeRequest: (workItemId, input) => Promise.resolve(fake.addChangeRequest(workItemId, input)),
    crAfter: (id, afterId) => {
      fake.changeRequestAfter(id, afterId);
      return Promise.resolve();
    },
    itemAfter: (id, afterId) => {
      fake.itemAfter(id, afterId);
      return Promise.resolve();
    },
  });
});
