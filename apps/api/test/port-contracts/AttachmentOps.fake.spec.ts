import type { Feature } from '../../src/product/core/domain/types.js';
import { FakeAttachmentOps } from '../../src/product/core/ports/__fakes__/FakeAttachmentOps.js';
import { describeAttachmentOpsContract } from './AttachmentOps.contract.js';

describeAttachmentOpsContract('fake', () => {
  const port = new FakeAttachmentOps();
  return {
    port,
    seed: (row) => {
      port.memory.state.attachmentOps.set(row.id, structuredClone(row));
      return Promise.resolve();
    },
    feature: (customerId, id, exists) => {
      if (exists) port.memory.state.features.set(id, { id, customerId } as Feature);
      else port.memory.state.features.delete(id);
      return Promise.resolve();
    },
  };
});
