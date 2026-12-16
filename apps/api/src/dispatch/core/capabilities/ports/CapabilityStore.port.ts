// Where capabilities are kept, schema `dispatch` (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 10). The store keeps what it is given; the rules (`rules.ts`) are the service's, before it calls
// here. The unique key on (repository, functional area) backs "one capability per functional area".

export interface StoredCapability {
  id: string;
  customerId: string;
  name: string;
  purpose: string | null;
  members: { repositoryId: string; functionalAreaId: string }[];
  createdBy: string | null;
  updatedAt: Date;
}

export interface CapabilityWrite {
  customerId: string;
  name: string;
  purpose: string | null;
  members: { repositoryId: string; functionalAreaId: string }[];
}

export interface ICapabilityStore {
  // The customer's, by name.
  list(customerId: string): Promise<StoredCapability[]>;
  get(customerId: string, id: string): Promise<StoredCapability | null>;
  // `NAME_TAKEN` when the customer has one of that name; `IN_ANOTHER_CAPABILITY` when a member
  // is another's (the unique key, met in a race).
  create(write: CapabilityWrite, by: string): Promise<StoredCapability>;
  // Its name, purpose and members, replaced whole.
  update(id: string, write: CapabilityWrite): Promise<StoredCapability>;
  delete(customerId: string, id: string): Promise<void>;
}

let _impl: ICapabilityStore | undefined;

export function registerCapabilityStore(impl: ICapabilityStore): void {
  _impl = impl;
}

export function getCapabilityStore(): ICapabilityStore {
  if (!_impl) throw new Error('ICapabilityStore not wired. Call wireApiPorts() first.');
  return _impl;
}

export function resetCapabilityStore(): void {
  _impl = undefined;
}
