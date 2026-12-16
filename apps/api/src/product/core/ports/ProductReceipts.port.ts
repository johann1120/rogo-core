import type { ProductReceipt, ProductWrite } from '../domain/types.js';

// Mutation receipts stay inside their owning transaction. A remembered pre-edit value is a
// separate durable operation, so a lost reply can still construct the original Undo.
export interface IProductReceipts {
  remember(input: ProductWrite & { context: unknown }, value: unknown): Promise<unknown>;
  get(customerId: string, opId: string): Promise<ProductReceipt | null>;
}

let implementation: IProductReceipts | undefined;
export function registerProductReceipts(port: IProductReceipts): void {
  implementation = port;
}
export function getProductReceipts(): IProductReceipts {
  if (!implementation) throw new Error('ProductReceipts not wired');
  return implementation;
}
export function resetProductReceipts(): void {
  implementation = undefined;
}
