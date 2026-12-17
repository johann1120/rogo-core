import type { ProductWrite } from '../domain/types.js';

export interface ProductAreaMapping {
  customerId: string;
  productId: string;
  areaId: string;
  repositoryId: string;
  functionalAreaId: string;
  revision: string;
}
export interface ProductScope {
  customerId: string;
  productId: string;
}
// Only published identities enter this store. Pending publication belongs to the coordinator's
// operation, never to a successful mapping. Repository scope is explicit, even for one repo.
export interface IAreaMappings {
  clearCustomer(customerId: string): Promise<void>;
  scopes(repositoryId?: string): Promise<ProductScope[]>;
  repositories(scope: ProductScope): Promise<string[]>;
  selectRepositories(
    input: ProductWrite & ProductScope & { repositoryIds: string[] },
  ): Promise<string[]>;
  list(scope: ProductScope): Promise<ProductAreaMapping[]>;
  record(input: ProductWrite & ProductAreaMapping): Promise<ProductAreaMapping>;
}
