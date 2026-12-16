// The attachments store contract over the fake — part of `pnpm check`. Its Prisma twin is
// test/e2e/work-tracking/attachment-store.contract.e2e.spec.ts.

import { FakeAttachmentStore } from '../../src/work-tracking/core/attachments/ports/__fakes__/FakeAttachmentStore.js';

import { describeAttachmentStoreContract } from './AttachmentStore.contract.js';

describeAttachmentStoreContract('FakeAttachmentStore', () => {
  const store = new FakeAttachmentStore();
  return Promise.resolve({
    store,
    reset: (ids) => {
      for (const id of ids) {
        store.files.delete(id);
        store.contents.delete(id);
      }
      return Promise.resolve();
    },
    orphanBytes: (id, at) => {
      store.contents.set(id, { content: Buffer.from('lost'), writtenAt: at });
      return Promise.resolve();
    },
  });
});
