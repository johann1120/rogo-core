// Where the systems that may call are kept, schema `organization`
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 11). The store keeps what it is
// given; the rules (a customer that exists, Rogo's own not edited) are `systems.ts`'s, and the
// database backs up what it can with its CHECKs and the client id's unique index.

export interface StoredSystem {
  id: string;
  name: string;
  // Null for the built-in one.
  auth0ClientId: string | null;
  // The one customer it files for; null for Rogo's own (the built-in one, an operations System).
  customerId: string | null;
  // Where an operations System's work item proposals go; null on every other (a CHECK).
  proposesForCustomerId: string | null;
  builtIn: boolean;
  active: boolean;
  createdBy: string | null;
  createdAt: Date;
}

export interface SystemWrite {
  name: string;
  auth0ClientId: string;
  customerId: string | null;
  proposesForCustomerId?: string | null;
  createdBy: string | null;
}

// What an edit changes; what is left out stays.
export interface SystemChange {
  name?: string;
  auth0ClientId?: string;
  customerId?: string | null;
  proposesForCustomerId?: string | null;
  active?: boolean;
}

export interface ISystemStore {
  // Rogo's own first, then by name.
  list(): Promise<StoredSystem[]>;
  byIds(ids: readonly string[]): Promise<StoredSystem[]>;
  // Active or not: the resolver tells an unknown client from a deactivated one.
  byClientId(clientId: string): Promise<StoredSystem | null>;
  // `ClientIdTakenError` when another system has the client id.
  add(write: SystemWrite): Promise<StoredSystem>;
  // `SystemNotFoundError`, or `ClientIdTakenError`.
  update(id: string, change: SystemChange): Promise<StoredSystem>;
}

let _impl: ISystemStore | undefined;

export function registerSystemStore(impl: ISystemStore): void {
  _impl = impl;
}

export function getSystemStore(): ISystemStore {
  if (!_impl) {
    throw new Error('ISystemStore not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetSystemStore(): void {
  _impl = undefined;
}
