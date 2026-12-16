import type {
  CreateCustomerInput,
  UpdateCustomerInput,
} from '../../../change-requests/core/domain/inputs.js';
import type {
  CascadeCounts,
  Customer,
  ListOpts,
  Page,
  Product,
} from '../../../shared/core/domain/types.js';

export interface ICustomerService {
  list(opts?: ListOpts): Promise<Page<Customer>>;
  findById(id: string): Promise<Customer | null>;
  listChildren(id: string, opts?: ListOpts): Promise<Page<Product>>;
  create(input: CreateCustomerInput): Promise<Customer>;
  update(id: string, patch: UpdateCustomerInput): Promise<Customer>;
  delete(id: string): Promise<void>;
  previewDelete(id: string): Promise<CascadeCounts>;
}

let _impl: ICustomerService | undefined;

export function registerCustomerService(impl: ICustomerService): void {
  _impl = impl;
}

export function getCustomerService(): ICustomerService {
  if (!_impl) {
    throw new Error('ICustomerService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetCustomerService(): void {
  _impl = undefined;
}
