import type { ProductWorkLink } from '../domain/types.js';

export interface ProductRequestStore {
  ofProduct(customerId: string, productId: string): Promise<ProductWorkLink[]>;
}
