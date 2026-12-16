import { randomUUID } from 'node:crypto';
import { FakeWorkItemNoteStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemNoteStore.js';
import { describeWorkItemNoteStore } from './WorkItemNoteStore.contract.js';

describeWorkItemNoteStore('FakeWorkItemNoteStore', () => {
  const customerId = randomUUID();
  const workItems: [string, string] = [randomUUID(), randomUUID()];
  return {
    store: new FakeWorkItemNoteStore((id) => (workItems.includes(id) ? customerId : null)),
    customerId,
    workItems,
  };
});
