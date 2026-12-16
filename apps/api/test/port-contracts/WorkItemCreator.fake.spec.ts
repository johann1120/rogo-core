import { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import { describeWorkItemCreatorContract } from './WorkItemCreator.contract.js';
import { fakeWorkItemPortsHarness } from './WorkItemPorts.fake.js';

describeWorkItemCreatorContract('FakeWorkItemStore', () =>
  Promise.resolve(fakeWorkItemPortsHarness(new FakeWorkItemStore())),
);
