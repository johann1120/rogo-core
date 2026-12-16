import type {
  CreateProductInput,
  UpdateProductInput,
} from '../../../change-requests/core/domain/inputs.js';
import type {
  CascadeCounts,
  ListOpts,
  Page,
  Product,
  Project,
} from '../../../shared/core/domain/types.js';

export interface IProductService {
  list(opts?: ListOpts): Promise<Page<Product>>;
  findById(id: string): Promise<Product | null>;
  listChildren(id: string, opts?: ListOpts): Promise<Page<Project>>;
  create(input: CreateProductInput): Promise<Product>;
  update(id: string, patch: UpdateProductInput): Promise<Product>;
  delete(id: string): Promise<void>;
  previewDelete(id: string): Promise<CascadeCounts>;
}

let _impl: IProductService | undefined;

export function registerProductService(impl: IProductService): void {
  _impl = impl;
}

export function getProductService(): IProductService {
  if (!_impl) {
    throw new Error('IProductService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetProductService(): void {
  _impl = undefined;
}
