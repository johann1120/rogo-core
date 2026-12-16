import { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import { describeWorkItemCompletionContract } from './WorkItemCompletion.contract.js';
import { fakeWorkItemPortsHarness } from './WorkItemPorts.fake.js';

describeWorkItemCompletionContract('FakeWorkItemStore', () =>
  Promise.resolve(fakeWorkItemPortsHarness(new FakeWorkItemStore())),
);
