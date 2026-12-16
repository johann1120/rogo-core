import type {
  CreateClientInput,
  UpdateClientInput,
} from '../../../change-requests/core/domain/inputs.js';
import type {
  CascadeCounts,
  Client,
  Customer,
  ListOpts,
  Page,
} from '../../../shared/core/domain/types.js';

export interface IClientService {
  list(opts?: ListOpts): Promise<Page<Client>>;
  findById(id: string): Promise<Client | null>;
  listChildren(id: string, opts?: ListOpts): Promise<Page<Customer>>;
  create(input: CreateClientInput): Promise<Client>;
  update(id: string, patch: UpdateClientInput): Promise<Client>;
  delete(id: string): Promise<void>;
  previewDelete(id: string): Promise<CascadeCounts>;
}

let _impl: IClientService | undefined;

export function registerClientService(impl: IClientService): void {
  _impl = impl;
}

export function getClientService(): IClientService {
  if (!_impl) {
    throw new Error('IClientService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetClientService(): void {
  _impl = undefined;
}
