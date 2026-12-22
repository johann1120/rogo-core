import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ProductWorkLink } from '../domain/types.js';

export interface ProductRequestStore {
  ofProduct(customerId: string, productId: string, viewer: Viewer): Promise<ProductWorkLink[]>;
}
