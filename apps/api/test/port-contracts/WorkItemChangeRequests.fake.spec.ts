// The WorkItemChangeRequests contract over the in-memory work item store —
// part of `pnpm check`. Its Prisma twin is
// test/e2e/work-tracking/work-item-change-requests.contract.e2e.spec.ts.

import { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';

import { describeWorkItemChangeRequestsContract } from './WorkItemChangeRequests.contract.js';
import { fakeWorkItemPortsHarness } from './WorkItemPorts.fake.js';

describeWorkItemChangeRequestsContract('FakeWorkItemStore', () =>
  Promise.resolve(fakeWorkItemPortsHarness(new FakeWorkItemStore())),
);
