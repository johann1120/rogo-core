// The WorkItemsInFlight contract over the in-memory work item store — part of
// `pnpm check`. Its Prisma twin is test/e2e/work-tracking/work-items-in-flight.contract.e2e.spec.ts.

import { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';

import { fakeWorkItemPortsHarness } from './WorkItemPorts.fake.js';
import { describeWorkItemsInFlightContract } from './WorkItemsInFlight.contract.js';

describeWorkItemsInFlightContract('FakeWorkItemStore', () =>
  Promise.resolve(fakeWorkItemPortsHarness(new FakeWorkItemStore())),
);
