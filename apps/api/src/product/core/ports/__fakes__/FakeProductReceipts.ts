import type { IProductReceipts } from '../ProductReceipts.port.js';
import { ProductMemory } from './ProductMemory.js';

export class FakeProductReceipts implements IProductReceipts {
  constructor(readonly memory = new ProductMemory()) {}
  remember(input: Parameters<IProductReceipts['remember']>[0], value: unknown) {
    return this.memory.write('product.remember', input, () => value);
  }
  get(customerId: string, opId: string) {
    return Promise.resolve(
      structuredClone(this.memory.state.receipts.get(`${customerId}:${opId}`) ?? null),
    );
  }
}
