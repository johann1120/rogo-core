// The conversation store contract over the fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/work-tracking/conversation-store.contract.e2e.spec.ts.

import { FakeConversationStore } from '../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';

import { describeConversationStoreContract } from './ConversationStore.contract.js';

describeConversationStoreContract('FakeConversationStore', () => {
  const store = new FakeConversationStore();
  return Promise.resolve({
    store,
    reset: (ids) => {
      for (const id of ids) store.rows.delete(id);
      return Promise.resolve();
    },
  });
});
