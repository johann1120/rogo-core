// The WorkItemReader contract over the in-memory work item store — part of
// `pnpm check`. Its Prisma twin is test/e2e/work-tracking/work-item-reader.contract.e2e.spec.ts.

import { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';

import { fakeWorkItemPortsHarness } from './WorkItemPorts.fake.js';
import { describeWorkItemReaderContract } from './WorkItemReader.contract.js';

describeWorkItemReaderContract('FakeWorkItemStore', () =>
  Promise.resolve(fakeWorkItemPortsHarness(new FakeWorkItemStore())),
);
