// The target chat store contract over the fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/work-tracking/conversation-store.contract.e2e.spec.ts.

import { FakeTargetChatStore } from '../../src/work-tracking/core/target-chat/ports/__fakes__/FakeTargetChatStore.js';

import { describeTargetChatStoreContract } from './TargetChatStore.contract.js';

describeTargetChatStoreContract('FakeTargetChatStore', () => {
  const store = new FakeTargetChatStore();
  return Promise.resolve({
    store,
    reset: (ids) => {
      const proposals = [...store.proposalRows.values()]
        .filter((row) => ids.includes(row.conversationId))
        .map((row) => row.id);
      for (const id of ids) store.conversations.delete(id);
      for (const id of proposals) store.proposalRows.delete(id);
      const kept = store.decisions.filter((d) => !proposals.includes(d.proposalId));
      store.decisions.splice(0, store.decisions.length, ...kept);
      for (const id of ids) store.otherPurposes.delete(id);
      return Promise.resolve();
    },
    seedOtherPurpose: (id, lastActivityAt) => {
      store.addOtherPurpose(
        {
          id,
          type: 'intake',
          ref: { intakeId: id },
          customerId: id,
          openedBy: 'ada@example.com',
          activityType: 'cr_intake',
          agentId: id,
          descriptor: null,
          descriptorVersion: null,
          sessionKey: `cr-intake:${id}`,
          state: 'open',
          sessionOpen: false,
          createdAt: lastActivityAt,
          lastActivityAt,
          closedAt: null,
        },
        'cr_intake',
      );
      return Promise.resolve();
    },
    otherPurposeRow: (id) => {
      const row = store.conversations.get(id);
      return Promise.resolve(
        row === undefined
          ? null
          : { state: row.state, sessionOpen: row.sessionOpen, lastActivityAt: row.lastActivityAt },
      );
    },
  });
});
