import { randomUUID } from 'node:crypto';
import { FakeForwardedQuestionStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeForwardedQuestionStore.js';
import { describeForwardedQuestionStore } from './ForwardedQuestionStore.contract.js';

describeForwardedQuestionStore('FakeForwardedQuestionStore', () => {
  const customerId = randomUUID();
  const workItems: [string, string] = [randomUUID(), randomUUID()];
  return {
    store: new FakeForwardedQuestionStore((id) => (workItems.includes(id) ? customerId : null)),
    customerId,
    workItems,
  };
});
