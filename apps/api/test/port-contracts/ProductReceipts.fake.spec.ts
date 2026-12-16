import { FakeProductReceipts } from '../../src/product/core/ports/__fakes__/FakeProductReceipts.js';
import { describeProductReceiptsContract } from './ProductReceipts.contract.js';

describeProductReceiptsContract('fake', () => {
  const port = new FakeProductReceipts();
  return {
    port,
    seed: (receipt) => {
      port.memory.state.receipts.set(
        `${receipt.customerId}:${receipt.opId}`,
        structuredClone(receipt),
      );
      return Promise.resolve();
    },
  };
});
